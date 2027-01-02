//! The shapes of earlier pictures. A film's frames, and another look at the same parts, send a shape once and then only
//! its name: reading it, smoothing it and growing its tree takes longer than drawing it.
use super::*;
use crate::cuda::ShapeHandle;

/// A shape is forgotten when this many pictures have gone by without it.
pub(crate) const KEPT_FOR: u64 = 16;

/// A shape that comes with a request.
#[derive(Deserialize)]
pub(crate) struct NewShape {
    name: String,
    /// How many of the numbers are its own.
    floats: usize,
    /// How many bytes after them are the solid that the mesh was made from, and how near the mesh is to it, millimetres.
    #[serde(default)]
    solid: usize,
    #[serde(default)]
    chord: f64,
}

pub(crate) struct Kept {
    pub(crate) shape: Arc<Shape>,
    /// The picture it was last in.
    last: u64,
}

#[derive(Default)]
pub(crate) struct Shapes {
    /// By name and by the angle up to which an edge is smooth, in bits.
    pub(crate) all: HashMap<(String, u32), Kept>,
    pictures: u64,
    /// What the last picture left on the card for the next.
    pub(crate) on_card: Vec<Arc<ShapeHandle>>,
}

pub(crate) static SHAPES: LazyLock<Mutex<Shapes>> = LazyLock::new(Mutex::default);

impl Shapes {
    /// The shape of every part, or the names of those that are not here. The new ones are kept either way.
    pub(crate) fn find(parts: &[PartInput], crease: f32, new: &[NewShape], meshes: &[u8]) -> Result<Result<Vec<Arc<Shape>>, Vec<String>>, String> {
        let mut rest = meshes;
        let mut sent = Vec::with_capacity(new.len());
        for NewShape { name, floats, solid, chord } in new {
            let cut = || "The numbers of a shape are cut short.";
            let (mesh, after) = floats.checked_mul(4).filter(|_| floats % 9 == 0).and_then(|own| rest.split_at_checked(own)).ok_or_else(cut)?;
            let (solid, after) = after.split_at_checked(*solid).ok_or_else(cut)?;
            sent.push((name, mesh, solid, *chord));
            rest = after;
        }
        let grown: Vec<_> = sent.into_par_iter().map(|(name, mesh, solid, chord)| ((name.clone(), crease.to_bits()), Arc::new(smooth_shape(corners(mesh), crease, (solid, chord))))).collect();

        let mut held = SHAPES.lock().unwrap_or_else(|e| e.into_inner());
        // A picture of parts that bring their own STL makes nothing older.
        let now = held.pictures + u64::from(parts.iter().any(|part| part.shape.is_some()));
        held.all.extend(grown.into_iter().map(|(name, shape)| (name, Kept { shape, last: now })));
        let mut missing: Vec<String> = Vec::new();
        let mut named = Vec::with_capacity(parts.len());
        for part in parts {
            named.push(match &part.shape {
                None => None,
                Some(name) => {
                    let kept = held.all.get_mut(&(name.clone(), crease.to_bits()));
                    if kept.is_none() && !missing.contains(name) { missing.push(name.clone()); }
                    kept.map(|kept| { kept.last = now; Arc::clone(&kept.shape) })
                }
            });
        }
        if !missing.is_empty() { return Ok(Err(missing)); }
        held.pictures = now;
        held.all.retain(|_, kept| kept.last + KEPT_FOR > now);
        drop(held);
        parts.par_iter().zip(named).enumerate().map(|(i, (part, shape))| shape.map_or_else(|| read_stl(part, i, crease), Ok)).collect::<Result<_, _>>().map(Ok)
    }
}

fn read_stl(part: &PartInput, i: usize, crease: f32) -> Result<Arc<Shape>, String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(part.stl_b64.as_bytes()).map_err(|e| format!("Invalid STL base64 on part {i}: {e}"))?;
    Ok(Arc::new(smooth_shape(parse_stl_bytes(&bytes), crease, (&[], 0.0))))
}

fn smooth_shape(mut tris: Vec<GpuTriangle>, crease: f32, (solid, chord): (&[u8], f64)) -> Shape {
    compute_smooth_normals(&mut tris, crease);
    if crease > 0.0 && !solid.is_empty() { exact::sharpen(&mut tris, solid, chord); }
    Shape::new(tris)
}

fn corners(mesh: &[u8]) -> Vec<GpuTriangle> {
    let number = |b: &[u8]| f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
    mesh.chunks_exact(36).filter_map(|t| {
        let corner = |i: usize| Vec3::new(number(&t[i..]), number(&t[i + 4..]), number(&t[i + 8..]));
        make_tri(corner(0), corner(12), corner(24))
    }).collect()
}
