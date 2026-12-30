//! SketchUp files (`docs/plan-skp-import.md`, milestone 1).
//!
//! OpenSKP reads the file into its model (`openskp::parse_skp`). Lime then walks the definitions and placements itself
//! (D3) and triangulates each face with OpenSKP's `triangulate_face_3d`, so it can:
//!
//! - leave out what SketchUp does not draw: hidden faces and placements, and those on hidden tags (D6);
//! - count the placed triangles from the file's structure before building any, and refuse a file over
//!   [`SKP_TRIANGLE_LIMIT`] (D7);
//! - stop between definitions when asked to (D7);
//! - make one part per top-level group or component, or one for the whole file (D4), in SketchUp's own frame, in
//!   millimetres (D5);
//! - never make SketchUp's back-side copies, turn faces that point inward, and say which parts enclose nothing (D6).
//!
//! Each part comes back as binary STL bytes with its counts. Nothing here touches the plate: the window and the MCP
//! add the parts.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use openskp::{Definition, EntityId, Face, Instance, ParseOptions, ParseProgress, SkpModel};
use serde::Serialize;

/// The most placed triangles a SketchUp file may bring in: as many as a 256 MiB binary STL (Lime's file cap) holds,
/// `(256 MiB - 84) / 50`, so a `.skp` never brings in more than an STL can.
pub const SKP_TRIANGLE_LIMIT: u64 = 5_368_707;

/// Over this many top-level parts the file comes in as one object (D4).
pub const SKP_PART_LIMIT: usize = 200;

/// Placements nested deeper than this are refused, as OpenSKP's own scene builder does.
const MAX_DEPTH: usize = 256;

const INCH_MM: f64 = 25.4;

/// Corners closer than this are one point when edges are matched: `WELD_MM` of `src/mesh-check.ts`.
const WELD_MM: f64 = 1e-3;

/// A piece whose points all lie within this of one plane encloses nothing.
const FLAT_MM: f64 = 1e-3;

/// How a SketchUp file is read.
#[derive(Clone)]
pub struct SkpOptions {
    /// One part per top-level group or component (D4). `false` gives one part for the whole file.
    pub pieces: bool,
    /// Bring in faces and placements on hidden tags too (the MCP's `hiddenTags`).
    pub hidden_tags: bool,
    /// Set from another thread to stop the walk at its next definition. OpenSKP's own parse runs to its end.
    pub cancel: Option<Arc<AtomicBool>>,
    /// Called with each step: OpenSKP's reading stages, then each part built.
    pub progress: Option<Arc<dyn Fn(SkpProgress) + Send + Sync>>,
}

impl Default for SkpOptions {
    fn default() -> Self {
        SkpOptions {
            pieces: true,
            hidden_tags: false,
            cancel: None,
            progress: None,
        }
    }
}

/// One step of reading a SketchUp file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "step", rename_all = "camelCase")]
pub enum SkpProgress {
    /// OpenSKP is reading the file: its stage (`header`, `zip_extract`, `tlv_walk`, `legacy_walk`, `legacy_defs`) and
    /// how far through it is.
    Reading {
        stage: &'static str,
        current: u64,
        total: u64,
    },
    /// Lime is building part `part` (from 1) of `parts`.
    Building { part: usize, parts: usize },
}

/// Why a SketchUp file was not read. Each refusal changes nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SkpError {
    /// The file places more triangles than [`SKP_TRIANGLE_LIMIT`]; counted before any was built.
    TooManyTriangles {
        file: String,
        placed: u64,
        limit: u64,
    },
    /// Nothing visible has a face. `loose_lines` counts the lines it does hold.
    NoFaces { loose_lines: usize },
    /// OpenSKP could not read it, or the file's structure cannot be walked (a component that holds itself).
    Unreadable(String),
    /// The cancel flag was set.
    Cancelled,
}

impl SkpError {
    /// A short code for the MCP's refusals.
    pub fn code(&self) -> &'static str {
        match self {
            SkpError::TooManyTriangles { .. } => "too-many-triangles",
            SkpError::NoFaces { .. } => "no-faces",
            SkpError::Unreadable(_) => "unreadable",
            SkpError::Cancelled => "cancelled",
        }
    }
}

impl std::fmt::Display for SkpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SkpError::TooManyTriangles { file, placed, limit } => write!(
                f,
                "{file} places {} triangles; {} is the most. Hide tags in SketchUp, or export the parts you want to print.",
                thousands(*placed),
                thousands(*limit)
            ),
            SkpError::NoFaces { loose_lines: 0 } => {
                f.write_str("This SketchUp file has no faces to print.")
            }
            SkpError::NoFaces { loose_lines: 1 } => {
                f.write_str("This SketchUp file has no faces to print (it holds 1 line).")
            }
            SkpError::NoFaces { loose_lines } => write!(
                f,
                "This SketchUp file has no faces to print (it holds {} lines).",
                thousands(*loose_lines as u64)
            ),
            SkpError::Unreadable(why) => f.write_str(why),
            SkpError::Cancelled => f.write_str("Reading the SketchUp file was cancelled."),
        }
    }
}

impl std::error::Error for SkpError {}

/// What was in the file and was not brought in, counted where it was placed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkpLeftOut {
    /// Faces and placements hidden in SketchUp.
    pub hidden: usize,
    /// Faces and placements on hidden tags (0 when `hidden_tags` brings them in).
    pub hidden_tags: usize,
    /// Edges with no face: lines, and each arc or circle drawn as lines once.
    pub loose_lines: usize,
    /// Triangles of SketchUp's back-side copies, which OpenSKP's scene builder would add where a face's two sides
    /// differ. Lime never makes them: one surface is one surface.
    pub back_sides: usize,
    /// Placed images.
    pub images: usize,
    /// Materials used that carry a texture; it is not printable.
    pub textures: usize,
}

/// One printable part: a top-level group or component, the faces loose at the model's root, or the whole file.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkpPart {
    /// The placement's name, else its component's, else `<file>-<n>`; unique within the file.
    pub name: String,
    /// Binary STL, millimetres, in SketchUp's frame (Z up), placed where SketchUp placed it.
    #[serde(skip)]
    pub stl: Vec<u8>,
    pub triangles: usize,
    /// Edges used by one triangle once corners within 1 µm are one point, as `edgeReport` counts them.
    pub open_edges: usize,
    /// SketchUp faces turned to agree with their neighbours, and outward where a piece is closed.
    pub turned_faces: usize,
    /// Pieces whose faces could not be made to agree (a Möbius-like strip); left as they were.
    pub unturnable_pieces: usize,
    /// Every piece lies in one plane, so the part encloses nothing: it comes in with Don't print set.
    pub encloses_nothing: bool,
    /// The colour of the material on most of its area, `#rrggbb` (D8 B); a textured one counts as its average colour.
    /// None when most of it is unpainted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// A SketchUp file read into parts.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkpImport {
    /// The SketchUp version that saved the file, as the file gives it (`{17.0.1}`).
    pub sketchup: String,
    /// The file's display unit (2021+ files only). Geometry is in inches whatever it says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub units: Option<String>,
    pub parts: Vec<SkpPart>,
    /// Top-level parts with faces in the file. Over [`SKP_PART_LIMIT`] they come in as one part.
    pub parts_in_file: usize,
    /// The parts were joined into one: `pieces` was off, or the file had over [`SKP_PART_LIMIT`].
    pub joined: bool,
    /// Placed triangles counted from the file's structure before any was built.
    pub placed_triangles: u64,
    pub turned_faces: usize,
    pub left_out: SkpLeftOut,
    /// Names of the materials on the faces brought in.
    pub materials: Vec<String>,
    /// Top-level entities of a classic file OpenSKP could not read; above 0 the file lost geometry.
    pub unread_root_entities: usize,
}

/// Read a SketchUp file into printable parts. Runs inside `catch_unwind`: a file that makes the reader panic is
/// refused like any unreadable file.
pub fn load_skp(filename: &str, bytes: &[u8], options: &SkpOptions) -> Result<SkpImport, SkpError> {
    match catch_unwind(AssertUnwindSafe(|| {
        load_skp_inner(filename, bytes, options)
    })) {
        Ok(result) => result,
        Err(_) => Err(SkpError::Unreadable(
            "SketchUp file could not be read: the reader stopped on something it did not expect."
                .into(),
        )),
    }
}

fn load_skp_inner(
    filename: &str,
    bytes: &[u8],
    options: &SkpOptions,
) -> Result<SkpImport, SkpError> {
    let mut parse = ParseOptions::default();
    if let Some(progress) = &options.progress {
        let progress = Arc::clone(progress);
        parse.progress = Some(Arc::new(move |p: &ParseProgress| {
            progress(SkpProgress::Reading {
                stage: p.stage.name(),
                current: p.current,
                total: p.total,
            })
        }));
    }
    let model =
        openskp::parse_skp(bytes, &parse).map_err(|e| SkpError::Unreadable(read_error(&e)))?;
    let file = file_name(filename);
    let stem = file_stem(&file);
    let mut walk = Walk::new(&model, options);
    walk.check_cancel()?;

    // D7: count before building anything.
    let placed = walk.count_root()?;
    if placed > SKP_TRIANGLE_LIMIT {
        return Err(SkpError::TooManyTriangles {
            file,
            placed,
            limit: SKP_TRIANGLE_LIMIT,
        });
    }

    // D4: the faces loose at the root, then each visible top-level placement.
    let root = model.root();
    let mut sources: Vec<Source> = Vec::new();
    if root
        .faces
        .values()
        .any(|f| walk.skip_face(f).is_none() && face_triangle_count(root, f) > 0)
    {
        sources.push(Source::Root);
    }
    for (index, inst) in root.instances.iter().enumerate() {
        if walk.skip_instance(inst).is_some() {
            continue;
        }
        let Some(def) = inst.ref_idx.and_then(|r| model.definitions.get(&r)) else {
            continue;
        };
        if def.is_image || walk.count_def_cached(def.id) == 0 {
            continue;
        }
        sources.push(Source::Placement(index));
    }
    let parts_in_file = sources.len();
    let joined = !options.pieces || parts_in_file > SKP_PART_LIMIT;

    // The root's own counts (its hidden faces, loose lines, placements left out) are taken once, whichever parts come.
    walk.tally_root();

    let color = |soup: &Soup| {
        soup.main_material().map(|i| {
            let [r, g, b, _] = model.materials[i].color;
            format!("#{r:02x}{g:02x}{b:02x}")
        })
    };
    let mut parts = Vec::new();
    let mut turned_faces = 0;
    if joined {
        walk.progress(1, 1);
        let mut soup = Soup::default();
        for source in &sources {
            walk.emit_source(*source, &mut soup)?;
        }
        if !soup.tris.is_empty() {
            let color = color(&soup);
            let part = finish_part(stem.clone(), soup, color);
            turned_faces += part.turned_faces;
            parts.push(part);
        }
    } else {
        let mut names = NameBook::default();
        for (n, source) in sources.iter().enumerate() {
            walk.progress(n + 1, sources.len());
            let mut soup = Soup::default();
            walk.emit_source(*source, &mut soup)?;
            if soup.tris.is_empty() {
                continue;
            }
            let wanted = match source {
                Source::Root => stem.clone(),
                Source::Placement(index) => {
                    let inst = &root.instances[*index];
                    let def = inst.ref_idx.and_then(|r| model.definitions.get(&r));
                    placement_name(inst, def).unwrap_or_else(|| format!("{stem}-{}", n + 1))
                }
            };
            let color = color(&soup);
            let part = finish_part(names.take(&wanted), soup, color);
            turned_faces += part.turned_faces;
            parts.push(part);
        }
    }
    if parts.is_empty() {
        return Err(SkpError::NoFaces {
            loose_lines: walk.left.loose_lines,
        });
    }
    let materials: Vec<String> = walk
        .materials
        .iter()
        .map(|&i| model.materials[i].name.clone())
        .collect();
    walk.left.textures = walk
        .materials
        .iter()
        .filter(|&&i| model.materials[i].texture.is_some())
        .count();
    Ok(SkpImport {
        sketchup: model.version.clone(),
        units: model.units.clone(),
        parts,
        parts_in_file,
        joined,
        placed_triangles: placed,
        turned_faces,
        left_out: walk.left.clone(),
        materials,
        unread_root_entities: model.unread_root_entities,
    })
}

/// OpenSKP's error as a sentence: "SketchUp file could not be read at tlv_walk, record 1,203 of 5,881."
fn read_error(e: &openskp::SkpParseError) -> String {
    let mut s = String::from("SketchUp file could not be read");
    if let Some(stage) = e.stage() {
        s.push_str(" at ");
        s.push_str(stage.name());
    }
    if let (Some(r), Some(t)) = (e.record_index(), e.total_records()) {
        s.push_str(&format!(", record {} of {}", thousands(r), thousands(t)));
    }
    let message = e.message().trim();
    if !message.is_empty() {
        s.push_str(&format!(" ({message})"));
    }
    s.push('.');
    s
}

fn thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

fn file_name(filename: &str) -> String {
    let name = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(filename)
        .trim();
    if name.is_empty() {
        "SketchUp file".into()
    } else {
        name.to_owned()
    }
}

fn file_stem(file: &str) -> String {
    match file.rfind('.') {
        Some(dot) if dot > 0 => file[..dot].to_owned(),
        _ => file.to_owned(),
    }
}

/// SketchUp's own numbering of an unnamed item ("Group#3", "Component12#2") or OpenSKP's stand-in ("Component_5"):
/// a name that says nothing.
fn generic_name(name: &str) -> bool {
    let name = name.trim();
    if name.is_empty() {
        return true;
    }
    if let Some(rest) = name.strip_prefix("Component_") {
        return !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit());
    }
    let Some(rest) = name
        .strip_prefix("Group")
        .or_else(|| name.strip_prefix("Component"))
    else {
        return false;
    };
    let rest = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    match rest.strip_prefix('#') {
        Some(index) => !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit()),
        None => false,
    }
}

/// D4's name: the placement's, else its component's; `None` when both only number the item.
fn placement_name(inst: &Instance, def: Option<&Definition>) -> Option<String> {
    if !generic_name(&inst.name) {
        return Some(inst.name.trim().to_owned());
    }
    def.filter(|d| !generic_name(&d.name))
        .map(|d| d.name.trim().to_owned())
}

/// Repeats get " 2", " 3", as `unusedName` does on the plate.
#[derive(Default)]
struct NameBook(HashSet<String>);

impl NameBook {
    fn take(&mut self, wanted: &str) -> String {
        if self.0.insert(wanted.to_owned()) {
            return wanted.to_owned();
        }
        let mut n = 2;
        loop {
            let name = format!("{wanted} {n}");
            if self.0.insert(name.clone()) {
                return name;
            }
            n += 1;
        }
    }
}

#[derive(Clone, Copy)]
enum Source {
    /// The faces drawn loose at the model's root.
    Root,
    /// The root's placement at this index.
    Placement(usize),
}

#[derive(Clone, Copy)]
enum Skip {
    Hidden,
    HiddenTag,
}

/// A 13-value SketchUp transform with its scale term folded in: row-major 3x3, then the translation, in inches.
#[derive(Clone, Copy)]
struct Affine([f64; 12]);

impl Affine {
    const IDENTITY: Affine = Affine([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]);

    fn from_skp(m: &[f64]) -> Affine {
        if m.len() < 12 {
            return Affine::IDENTITY;
        }
        let s = if m.len() >= 13 && m[12].is_finite() && m[12] != 0.0 {
            m[12]
        } else {
            1.0
        };
        let mut o = [0.0; 12];
        for (slot, v) in o.iter_mut().zip(m) {
            *slot = v * s;
        }
        Affine(o)
    }

    /// `self` after `child`: a point placed by `child`, then by `self`.
    fn then(&self, child: &Affine) -> Affine {
        let (a, b) = (&self.0, &child.0);
        let mut o = [0.0; 12];
        for r in 0..3 {
            for c in 0..3 {
                o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
            }
            o[9 + r] = a[r * 3] * b[9] + a[r * 3 + 1] * b[10] + a[r * 3 + 2] * b[11] + a[9 + r];
        }
        Affine(o)
    }

    fn apply(&self, p: [f64; 3]) -> [f64; 3] {
        let m = &self.0;
        [
            m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[9],
            m[3] * p[0] + m[4] * p[1] + m[5] * p[2] + m[10],
            m[6] * p[0] + m[7] * p[1] + m[8] * p[2] + m[11],
        ]
    }

    fn det(&self) -> f64 {
        let m = &self.0;
        m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6])
            + m[2] * (m[3] * m[7] - m[4] * m[6])
    }
}

/// A part's triangles in millimetres, each with the placed SketchUp face it came from.
#[derive(Default)]
struct Soup {
    tris: Vec<[[f64; 3]; 3]>,
    faces: Vec<u32>,
    /// The area each material covers, by its index in the file; None is unpainted.
    painted: BTreeMap<Option<usize>, f64>,
}

impl Soup {
    /// The material on most of the area; on a tie, unpainted, then the first of the file.
    fn main_material(&self) -> Option<usize> {
        let mut best = (None, 0.0);
        for (&index, &area) in &self.painted {
            if area > best.1 * (1.0 + 1e-9) {
                best = (index, area);
            }
        }
        best.0
    }
}

struct Walk<'a> {
    model: &'a SkpModel,
    hidden_tags: HashSet<&'a str>,
    cancel: Option<Arc<AtomicBool>>,
    progress: Option<Arc<dyn Fn(SkpProgress) + Send + Sync>>,
    counts: HashMap<EntityId, u64>,
    loose: HashMap<EntityId, usize>,
    /// Each face's triangles in its definition's frame, by (definition, face).
    local: HashMap<(EntityId, EntityId), Vec<[[f64; 3]; 3]>, Fast>,
    left: SkpLeftOut,
    /// Indexes into `model.materials` of the materials on faces brought in.
    materials: BTreeSet<usize>,
    next_face: u32,
}

impl<'a> Walk<'a> {
    fn new(model: &'a SkpModel, options: &SkpOptions) -> Self {
        let hidden_tags = if options.hidden_tags {
            HashSet::new()
        } else {
            model
                .layers
                .iter()
                .filter(|l| l.hidden && !l.name.is_empty())
                .map(|l| l.name.as_str())
                .collect()
        };
        Walk {
            model,
            hidden_tags,
            cancel: options.cancel.clone(),
            progress: options.progress.clone(),
            counts: HashMap::new(),
            loose: HashMap::new(),
            local: HashMap::default(),
            left: SkpLeftOut::default(),
            materials: BTreeSet::new(),
            next_face: 0,
        }
    }

    fn check_cancel(&self) -> Result<(), SkpError> {
        match &self.cancel {
            Some(flag) if flag.load(Ordering::Relaxed) => Err(SkpError::Cancelled),
            _ => Ok(()),
        }
    }

    fn progress(&self, part: usize, parts: usize) {
        if let Some(progress) = &self.progress {
            progress(SkpProgress::Building { part, parts });
        }
    }

    fn skip_face(&self, f: &Face) -> Option<Skip> {
        if f.hidden {
            Some(Skip::Hidden)
        } else if self.hidden_tags.contains(f.layer.as_str()) {
            Some(Skip::HiddenTag)
        } else {
            None
        }
    }

    fn skip_instance(&self, i: &Instance) -> Option<Skip> {
        if i.hidden {
            Some(Skip::Hidden)
        } else if self.hidden_tags.contains(i.layer.as_str()) {
            Some(Skip::HiddenTag)
        } else {
            None
        }
    }

    fn tally(&mut self, skip: Skip) {
        match skip {
            Skip::Hidden => self.left.hidden += 1,
            Skip::HiddenTag => self.left.hidden_tags += 1,
        }
    }

    /// D7: the triangles the visible file places, from its structure, each definition counted once.
    fn count_root(&mut self) -> Result<u64, SkpError> {
        let model = self.model;
        let mut active = Vec::new();
        self.count(model.root(), &mut active)
    }

    fn count(&mut self, def: &'a Definition, active: &mut Vec<EntityId>) -> Result<u64, SkpError> {
        let model = self.model;
        let mut total: u64 = def
            .faces
            .values()
            .filter(|f| self.skip_face(f).is_none())
            .map(|f| face_triangle_count(def, f))
            .sum();
        for inst in &def.instances {
            if self.skip_instance(inst).is_some() {
                continue;
            }
            let Some(child) = inst.ref_idx.and_then(|r| model.definitions.get(&r)) else {
                continue;
            };
            if child.is_image {
                continue;
            }
            let n = match self.counts.get(&child.id) {
                Some(&n) => n,
                None => {
                    if active.contains(&child.id) {
                        return Err(SkpError::Unreadable(
                            "SketchUp file could not be read: a component holds itself.".into(),
                        ));
                    }
                    if active.len() >= MAX_DEPTH {
                        return Err(SkpError::Unreadable(format!(
                            "SketchUp file could not be read: components are nested more than {MAX_DEPTH} deep."
                        )));
                    }
                    active.push(child.id);
                    let n = self.count(child, active)?;
                    active.pop();
                    self.counts.insert(child.id, n);
                    n
                }
            };
            total = total.saturating_add(n);
        }
        Ok(total)
    }

    fn count_def_cached(&self, id: EntityId) -> u64 {
        self.counts.get(&id).copied().unwrap_or(0)
    }

    /// Edges with no face in a definition: each line once, each arc or circle once.
    fn loose_lines(&mut self, def: &Definition) -> usize {
        *self
            .loose
            .entry(def.id)
            .or_insert_with(|| def.loose_edge_runs().len())
    }

    /// The root's own left-out counts: its hidden faces and placements, its loose lines and images.
    fn tally_root(&mut self) {
        let root = self.model.root();
        self.left.loose_lines += self.loose_lines(root);
        for f in root.faces.values() {
            if let Some(skip) = self.skip_face(f) {
                self.tally(skip);
            }
        }
        for inst in &root.instances {
            if let Some(skip) = self.skip_instance(inst) {
                self.tally(skip);
            } else if inst
                .ref_idx
                .and_then(|r| self.model.definitions.get(&r))
                .is_some_and(|d| d.is_image)
            {
                self.left.images += 1;
            }
        }
    }

    fn material(&self, id: Option<EntityId>) -> Option<usize> {
        id.and_then(|id| self.model.material_index(id))
    }

    fn emit_source(&mut self, source: Source, soup: &mut Soup) -> Result<(), SkpError> {
        let model = self.model;
        let root = model.root();
        match source {
            Source::Root => self.emit_faces(root, &Affine::IDENTITY, None, soup),
            Source::Placement(index) => {
                let inst = &root.instances[index];
                let Some(def) = inst.ref_idx.and_then(|r| model.definitions.get(&r)) else {
                    return Ok(());
                };
                let xf = Affine::from_skp(&inst.matrix);
                let material = self.material(inst.material_id);
                self.emit(def, &xf, material, soup, 1)
            }
        }
    }

    /// A placed definition: its faces, then its visible placements, each under its own transform.
    fn emit(
        &mut self,
        def: &'a Definition,
        xf: &Affine,
        inherited: Option<usize>,
        soup: &mut Soup,
        depth: usize,
    ) -> Result<(), SkpError> {
        self.check_cancel()?;
        if depth > MAX_DEPTH {
            return Err(SkpError::Unreadable(format!(
                "SketchUp file could not be read: components are nested more than {MAX_DEPTH} deep."
            )));
        }
        self.left.loose_lines += self.loose_lines(def);
        for f in def.faces.values() {
            if let Some(skip) = self.skip_face(f) {
                self.tally(skip);
            }
        }
        self.emit_faces(def, xf, inherited, soup)?;
        let model = self.model;
        for inst in &def.instances {
            if let Some(skip) = self.skip_instance(inst) {
                self.tally(skip);
                continue;
            }
            let Some(child) = inst.ref_idx.and_then(|r| model.definitions.get(&r)) else {
                continue;
            };
            if child.is_image {
                self.left.images += 1;
                continue;
            }
            let child_xf = xf.then(&Affine::from_skp(&inst.matrix));
            let child_material = self.material(inst.material_id).or(inherited);
            self.emit(child, &child_xf, child_material, soup, depth + 1)?;
        }
        Ok(())
    }

    /// A definition's own visible faces, front side only, in millimetres.
    fn emit_faces(
        &mut self,
        def: &Definition,
        xf: &Affine,
        inherited: Option<usize>,
        soup: &mut Soup,
    ) -> Result<(), SkpError> {
        let mirrored = xf.det() < 0.0;
        for f in def.faces.values() {
            if self.skip_face(f).is_some() {
                continue;
            }
            let Some(local) = self.local_triangles(def, f) else {
                continue;
            };
            let count = local.len();
            let front = self.material(f.material_id).or(inherited);
            let back = self.material(f.back_material_id).or(inherited);
            if !self.same_sides(f, front, back) {
                self.left.back_sides += count;
            }
            self.materials.extend(front);
            self.materials.extend(back);
            let key = self.next_face;
            self.next_face = self.next_face.wrapping_add(1);
            for p in &self.local[&(def.id, f.id)] {
                let mut placed = p.map(|q| xf.apply(q).map(|v| v * INCH_MM));
                if mirrored {
                    placed.swap(1, 2);
                }
                if placed.iter().flatten().all(|v| v.is_finite()) {
                    let n = cross(sub(placed[1], placed[0]), sub(placed[2], placed[0]));
                    *soup.painted.entry(front.or(back)).or_default() += dot(n, n).sqrt() / 2.0;
                    soup.tris.push(placed);
                    soup.faces.push(key);
                }
            }
        }
        Ok(())
    }

    /// A face's triangles in its definition's frame, front side wound outward, made once however often the
    /// definition is placed. `None` when the face makes none.
    fn local_triangles(&mut self, def: &Definition, f: &Face) -> Option<&[[[f64; 3]; 3]]> {
        let tris = self.local.entry((def.id, f.id)).or_insert_with(|| {
            let loops = face_loops(def, f);
            if loops.is_empty() || loops[0].len() < 3 {
                return Vec::new();
            }
            let Some(normal) = f
                .normal
                .filter(|n| n.iter().all(|v| v.is_finite()))
                .or_else(|| {
                    let pts: Vec<[f64; 3]> = loops[0]
                        .iter()
                        .filter_map(|id| def.vertices.get(id).map(|v| [v.x, v.y, v.z]))
                        .collect();
                    openskp::compute_face_normal(&pts)
                })
            else {
                return Vec::new();
            };
            openskp::triangulate_face_3d(&def.vertices, &loops, normal)
                .into_iter()
                .filter_map(|t| {
                    let mut p = [[0.0; 3]; 3];
                    for (slot, id) in p.iter_mut().zip(t) {
                        let v = def.vertices.get(&id)?;
                        *slot = [v.x, v.y, v.z];
                    }
                    // The front is the side the face's normal points to.
                    if dot(cross(sub(p[1], p[0]), sub(p[2], p[0])), normal) < 0.0 {
                        p.swap(1, 2);
                    }
                    Some(p)
                })
                .collect()
        });
        if tris.is_empty() {
            None
        } else {
            Some(tris)
        }
    }

    /// Whether OpenSKP's scene builder would draw this face once (its two sides resolve alike), not as a front and a
    /// back copy (`build_local_face_groups`).
    fn same_sides(&self, f: &Face, front: Option<usize>, back: Option<usize>) -> bool {
        let model = self.model;
        let same = match (front, back) {
            (None, None) => match (model.face_front_color, model.face_back_color) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            },
            (Some(a), Some(b)) => a == b,
            _ => false,
        };
        if same && front.is_some_and(|i| model.materials[i].texture.is_some()) {
            const IDENTITY: [f64; 9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
            return f.uv_transform.unwrap_or(IDENTITY) == f.uv_transform_back.unwrap_or(IDENTITY);
        }
        same
    }
}

/// A face's loops as vertex ids, outer loop first, the way OpenSKP's scene builder reads them.
fn face_loops(def: &Definition, f: &Face) -> Vec<Vec<EntityId>> {
    f.loops
        .iter()
        .map(|lp| {
            let mut v: Vec<EntityId> = Vec::with_capacity(lp.len());
            for c in lp {
                let Some(edge) = def.edges.get(&c.edge_id) else {
                    continue;
                };
                let id = if c.orientation == 1 {
                    edge.v1_id
                } else {
                    edge.v2_id
                };
                if v.last() != Some(&id) {
                    v.push(id);
                }
            }
            if v.len() > 1 && v.first() == v.last() {
                v.pop();
            }
            v
        })
        .filter(|v| !v.is_empty())
        .collect()
}

/// The triangles a face makes, from its loops alone: `n + 2h - 2` for `n` corners and `h` holes.
fn face_triangle_count(def: &Definition, f: &Face) -> u64 {
    let loops = face_loops(def, f);
    match loops.first() {
        Some(outer) if outer.len() >= 3 => {
            let corners: u64 = loops.iter().map(|l| l.len() as u64).sum();
            let holes = loops.len() as u64 - 1;
            (corners + 2 * holes).saturating_sub(2)
        }
        _ => 0,
    }
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A small multiplicative hasher for the walk's integer keys (ids, grid cells, edge keys). The standard SipHash was
/// most of the time on a million-triangle part; resisting crafted collisions buys nothing when the triangle limit
/// bounds the work.
#[derive(Clone, Copy, Default)]
struct Fast;

impl std::hash::BuildHasher for Fast {
    type Hasher = FastHasher;
    fn build_hasher(&self) -> FastHasher {
        FastHasher(0)
    }
}

struct FastHasher(u64);

impl FastHasher {
    fn add(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

impl std::hash::Hasher for FastHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.add(u64::from(b));
        }
    }
    fn write_u32(&mut self, v: u32) {
        self.add(u64::from(v));
    }
    fn write_u64(&mut self, v: u64) {
        self.add(v);
    }
    fn write_i64(&mut self, v: i64) {
        self.add(v as u64);
    }
    fn write_usize(&mut self, v: usize) {
        self.add(v as u64);
    }
}

/// Corners within [`WELD_MM`] become one point, whichever side of a grid line they fall (`weld` in
/// `src/mesh-check.ts`).
struct Welder {
    /// The first point in each grid cell; `next` chains the rest.
    cells: HashMap<[i64; 3], u32, Fast>,
    next: Vec<u32>,
    points: Vec<[f64; 3]>,
}

impl Welder {
    fn new(capacity: usize) -> Self {
        Welder {
            cells: HashMap::with_capacity_and_hasher(capacity, Fast),
            next: Vec::with_capacity(capacity),
            points: Vec::with_capacity(capacity),
        }
    }

    fn find(&self, cell: [i64; 3], p: [f64; 3]) -> Option<u32> {
        let mut id = *self.cells.get(&cell)?;
        loop {
            let q = self.points[id as usize];
            if (0..3).all(|k| (q[k] - p[k]).abs() <= WELD_MM) {
                return Some(id);
            }
            id = self.next[id as usize];
            if id == u32::MAX {
                return None;
            }
        }
    }

    fn id(&mut self, p: [f64; 3]) -> u32 {
        let cell = p.map(|v| (v / WELD_MM).floor() as i64);
        if let Some(id) = self.find(cell, p) {
            return id;
        }
        for di in -1..=1 {
            for dj in -1..=1 {
                for dk in -1..=1 {
                    if di == 0 && dj == 0 && dk == 0 {
                        continue;
                    }
                    if let Some(id) = self.find([cell[0] + di, cell[1] + dj, cell[2] + dk], p) {
                        return id;
                    }
                }
            }
        }
        let id = self.points.len() as u32;
        self.points.push(p);
        let head = self.cells.entry(cell).or_insert(u32::MAX);
        self.next.push(*head);
        *head = id;
        id
    }
}

/// D6 on one part's triangles: corners welded, faces turned to agree and closed pieces turned outward, open edges
/// counted, flat parts found; then written as binary STL.
fn finish_part(name: String, soup: Soup, color: Option<String>) -> SkpPart {
    let Soup { mut tris, faces, .. } = soup;
    let mut welder = Welder::new(tris.len());
    let mut corners: Vec<[u32; 3]> = Vec::with_capacity(tris.len());
    let mut kept: Vec<usize> = Vec::with_capacity(tris.len());
    for (i, t) in tris.iter().enumerate() {
        let c = t.map(|p| welder.id(p));
        if c[0] != c[1] && c[1] != c[2] && c[0] != c[2] {
            corners.push(c);
            kept.push(i);
        }
    }
    let points = welder.points;
    let n = corners.len();

    // Half-edges (triangle * 3 + side) sorted by their undirected edge, so the triangles on one edge are a run.
    let edge_key = |h: usize| {
        let c = corners[h / 3];
        let (a, b) = (c[h % 3], c[(h + 1) % 3]);
        (u64::from(a.min(b)) << 32) | u64::from(a.max(b))
    };
    let forward = |h: usize| {
        let c = corners[h / 3];
        c[h % 3] < c[(h + 1) % 3]
    };
    let mut half: Vec<(u64, u32)> = (0..n * 3).map(|h| (edge_key(h), h as u32)).collect();
    half.sort_unstable();
    // For each half-edge, the start and length of its edge's run in `half`.
    let mut run = vec![(0u32, 0u32); n * 3];
    let mut open_edges = 0;
    let mut i = 0;
    while i < half.len() {
        let mut j = i + 1;
        while j < half.len() && half[j].0 == half[i].0 {
            j += 1;
        }
        if j - i == 1 {
            open_edges += 1;
        }
        for &(_, h) in &half[i..j] {
            run[h as usize] = (i as u32, (j - i) as u32);
        }
        i = j;
    }

    // Pieces: triangles joined across edges with exactly two triangles. `flip[t]` makes neighbours run their shared
    // edge in opposite directions.
    let mut piece = vec![false; n];
    let mut flip = vec![false; n];
    let mut turned = vec![false; n];
    let mut unturnable_pieces = 0;
    let mut all_flat = true;
    let mut queue = VecDeque::new();
    for seed in 0..n {
        if piece[seed] {
            continue;
        }
        piece[seed] = true;
        let mut members = vec![seed];
        let mut agrees = true;
        let mut closed = true;
        queue.push_back(seed);
        while let Some(t) = queue.pop_front() {
            for side in 0..3 {
                let h = t * 3 + side;
                let (start, len) = run[h];
                if len != 2 {
                    closed = false;
                    continue;
                }
                let (a, b) = (
                    half[start as usize].1 as usize,
                    half[start as usize + 1].1 as usize,
                );
                let other_h = if a == h { b } else { a };
                let other = other_h / 3;
                if other == t {
                    closed = false;
                    continue;
                }
                // As stored, the two agree when they run the edge in opposite directions.
                let want = flip[t] ^ (forward(h) == forward(other_h));
                if !piece[other] {
                    piece[other] = true;
                    flip[other] = want;
                    members.push(other);
                    queue.push_back(other);
                } else if flip[other] != want {
                    agrees = false;
                }
            }
        }
        if !agrees {
            unturnable_pieces += 1;
            for &t in &members {
                flip[t] = false;
            }
        } else {
            // Which way the piece faces: outward when it is closed, else the way most of its area already faced.
            let reverse = if closed {
                let mut volume = 0.0;
                for &t in &members {
                    let [a, b, c] = corners[t].map(|i| points[i as usize]);
                    let v = dot(a, cross(b, c));
                    volume += if flip[t] { -v } else { v };
                }
                volume < 0.0
            } else {
                let (mut kept_area, mut flipped_area) = (0.0, 0.0);
                for &t in &members {
                    let [a, b, c] = corners[t].map(|i| points[i as usize]);
                    let n = cross(sub(b, a), sub(c, a));
                    let area = dot(n, n).sqrt();
                    if flip[t] {
                        flipped_area += area;
                    } else {
                        kept_area += area;
                    }
                }
                flipped_area > kept_area
            };
            for &t in &members {
                flip[t] ^= reverse;
                turned[t] = flip[t];
            }
        }
        if all_flat && !piece_is_flat(&members, &corners, &points) {
            all_flat = false;
        }
    }

    let mut turned_keys = HashSet::new();
    for (t, &f) in turned.iter().enumerate() {
        if f {
            turned_keys.insert(faces[kept[t]]);
        }
    }
    for (t, &f) in flip.iter().enumerate() {
        if f {
            tris[kept[t]].swap(1, 2);
        }
    }

    let mut stl = Vec::with_capacity(84 + kept.len() * 50);
    let mut header = [0u8; 80];
    let label = b"binary STL from a SketchUp file, by Lime Slice";
    header[..label.len()].copy_from_slice(label);
    stl.extend_from_slice(&header);
    stl.extend_from_slice(&(kept.len() as u32).to_le_bytes());
    for &i in &kept {
        let [a, b, c] = tris[i];
        let n = cross(sub(b, a), sub(c, a));
        let len = dot(n, n).sqrt();
        let n = if len > 0.0 {
            n.map(|v| v / len)
        } else {
            [0.0; 3]
        };
        for v in [n, a, b, c] {
            for x in v {
                stl.extend_from_slice(&(x as f32).to_le_bytes());
            }
        }
        stl.extend_from_slice(&[0, 0]);
    }

    SkpPart {
        name,
        stl,
        triangles: kept.len(),
        open_edges,
        turned_faces: turned_keys.len(),
        unturnable_pieces,
        encloses_nothing: n > 0 && all_flat,
        color,
    }
}

/// Every point of the piece within [`FLAT_MM`] of the plane of its largest triangle.
fn piece_is_flat(members: &[usize], corners: &[[u32; 3]], points: &[[f64; 3]]) -> bool {
    let mut best = (0.0, [0.0; 3], [0.0; 3]);
    for &t in members {
        let [a, b, c] = corners[t].map(|i| points[i as usize]);
        let n = cross(sub(b, a), sub(c, a));
        let len = dot(n, n).sqrt();
        if len > best.0 {
            best = (len, n.map(|v| v / len), a);
        }
    }
    if best.0 == 0.0 {
        return true;
    }
    let (_, normal, origin) = best;
    members.iter().all(|&t| {
        corners[t]
            .iter()
            .all(|&i| dot(sub(points[i as usize], origin), normal).abs() <= FLAT_MM)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thousands_groups_digits() {
        assert_eq!(thousands(0), "0");
        assert_eq!(thousands(999), "999");
        assert_eq!(thousands(1_000), "1,000");
        assert_eq!(thousands(8_388_608), "8,388,608");
    }

    #[test]
    fn generic_names_are_skipped() {
        for name in [
            "Group#3",
            "Component#12",
            "Group86#2",
            "Component_5",
            "",
            "  ",
        ] {
            assert!(generic_name(name), "{name:?}");
        }
        for name in [
            "Group",
            "Chair",
            "Group#",
            "Component_",
            "Group#3b",
            "Front door",
        ] {
            assert!(!generic_name(name), "{name:?}");
        }
    }

    #[test]
    fn repeated_names_are_numbered() {
        let mut book = NameBook::default();
        assert_eq!(book.take("Leg"), "Leg");
        assert_eq!(book.take("Leg"), "Leg 2");
        assert_eq!(book.take("Leg"), "Leg 3");
        assert_eq!(book.take("Leg 2b"), "Leg 2b");
    }

    #[test]
    fn transforms_compose_child_first() {
        // Child: translate x by 1. Parent: rotate 90 degrees about Z.
        let child = Affine::from_skp(&[
            1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0,
        ]);
        let parent = Affine::from_skp(&[
            0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0,
        ]);
        let p = parent.then(&child).apply([0.0, 0.0, 0.0]);
        assert!(
            (p[0] - 0.0).abs() < 1e-12 && (p[1] - 1.0).abs() < 1e-12,
            "{p:?}"
        );
        // The scale term divides: 1/w = 0.5 halves everything.
        let half = Affine::from_skp(&[
            1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 2.0, 0.0, 0.0, 0.5,
        ]);
        assert_eq!(half.apply([2.0, 0.0, 0.0]), [2.0, 0.0, 0.0]);
    }
}
