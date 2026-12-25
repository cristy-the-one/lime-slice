//! The steps the store has built, kept by everything that led to them, so a step asked for again after the same history
//! is handed back instead of built again (docs/plan-build-wins.md, W1).
//!
//! A step's trail is a hash of its root's source, of every step above it, and of its own op and number. The kernel
//! gives one answer to one question, so two steps with one trail hold one solid. A rerun of a recipe asks for the steps
//! of the run before, in new trees: it finds each of them here up to the first that changed, and builds from there.
//! Parts made by the same steps are built once.
//!
//! What is kept is the solid itself, shared and not copied, with its mesh as it was answered. It is let go when the
//! project closes (`forget`) and, past a share of the machine's memory (`limit`), a step at a time: first those that
//! neither this run of a recipe nor the last one used, then those that are the cheapest to build for their size.
//!
//! Not the least recently used: a rerun asks for the steps in the order they were made, so in a store that is a little too
//! small each step had just been let go when it was needed again, and nothing at all was handed back (found 2026-12-25 on a
//! garden of 109 parts that wants 700 MB, where the store held 384).

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};
use std::time::Instant;

use super::build::Built;
use super::ops::{Op, ToolRef};
use super::outcome::BinObject;
use super::shape::Shape;
use super::{Fingerprint, NodeId};

/// What led to a solid. None on a node when that is not known: its solid came from a file, or a step under it did.
pub(super) type Trail = [u8; 32];

/// A solid as it was when it was built, for `Verify`: its volume and counts, and the bytes it is saved as. They are read at
/// once, since Open CASCADE adds to the edges and faces a later step shares: a curve in a new face's plane, or its marks
/// that a face was checked and that a solid is part of a compound.
#[derive(Clone, PartialEq)]
pub(super) struct Print(Fingerprint, Vec<u8>);

impl Print {
    pub(super) fn of(shape: &Shape) -> Print {
        Print(shape.fingerprint(), shape.brep_bytes().unwrap_or_default())
    }

    /// Where a solid built again is not the one first built.
    pub(super) fn differs(&self, again: &Print) -> Option<String> {
        if self.0 != again.0 {
            return Some(format!("{:?} became {:?}", self.0, again.0));
        }
        if self.1.len() != again.1.len() {
            return Some(format!("its {} saved bytes became {}", self.1.len(), again.1.len()));
        }
        // A blend may list an edge's two curves in either order, by where they lie in memory: the same bytes, some of them
        // in each other's place. Any number that is not the same shows in the count.
        let count = |bytes: &[u8]| {
            bytes.iter().fold([0_usize; 256], |mut seen, &byte| {
                seen[usize::from(byte)] += 1;
                seen
            })
        };
        let off = self.1.iter().zip(&again.1).filter(|(a, b)| a != b).count();
        (off > 0 && count(&self.1) != count(&again.1)).then(|| format!("{off} of its {} saved bytes", self.1.len()))
    }
}

/// The least and the most memory the kept steps may take, and the share of the machine's in between.
const LEAST_BYTES: usize = 384 << 20;
const MOST_BYTES: usize = 2 << 30;
const MEMORY_SHARE: u64 = 8;

fn machine_limit() -> usize {
    static LIMIT: LazyLock<usize> = LazyLock::new(|| {
        let share = crate::memory::installed().map_or(0, |bytes| bytes / MEMORY_SHARE);
        usize::try_from(share).unwrap_or(MOST_BYTES).clamp(LEAST_BYTES, MOST_BYTES)
    });
    *LIMIT
}

/// How much a step is worth keeping, and which run used it last.
#[derive(Clone, Copy, Default)]
struct Rank {
    run: u64,
    /// The time it took to build, for each byte it takes, on top of what the last step let go was worth: so a step that is
    /// not asked for again sinks as others come and go.
    worth: f64,
}

/// A step's own weight in that, from its trail, 1/16 to 16. Steps that all cost the same would otherwise go in the order
/// they came, which is the order they are needed in; so some of them stay for good, and those are handed back each time.
fn lot(trail: &Trail) -> f64 {
    (f64::from(trail[0]) / 255.0 * 8.0 - 4.0).exp2()
}

/// The order things are let go in: what neither this run nor the last one used, then what is worth the least.
fn first_out(a: &Rank, b: &Rank, run: u64) -> std::cmp::Ordering {
    let recent = |rank: &Rank| rank.run + 1 >= run;
    recent(a).cmp(&recent(b)).then(a.worth.total_cmp(&b.worth))
}

/// A face's share of that, with its surface, its edges and their curves. A step's solid shares the faces the step left
/// alone with the solid it was built on, so only those the step made are counted.
const FACE_BYTES: usize = 6 << 10;
/// Tool boxes kept: a few hundred bytes each.
const KEPT_ANSWERS: usize = 20_000;

/// Whether kept steps are handed back. `Verify` builds each of them again and compares, for tests and measurements.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum KeptMode {
    #[default]
    On,
    Off,
    Verify,
}

/// A hash of `parts`, each with its length before it, so no two lists read the same.
fn trail_of(parts: &[&[u8]]) -> Trail {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    hash.finalize().into()
}

/// The op as its text says it, but for the names a join gives its tool, which say nothing about the result. None for an
/// op whose text does not say all it asks: a split to print's numbers are never written out.
fn asked_text(op: &Op) -> Option<Vec<u8>> {
    if matches!(op, Op::Partition { .. }) {
        return None;
    }
    let Op::Join { .. } = op else {
        return serde_json::to_vec(op).ok();
    };
    let mut asked = op.clone();
    name_tool(&mut asked, &ToolRef { key: String::new(), node: 0, object: None, name: None }, false);
    serde_json::to_vec(&asked).ok()
}

/// Gives a join its tool's names; any other op is left as it is.
fn name_tool(op: &mut Op, name: &ToolRef, keep: bool) {
    if let Op::Join { tool, keep_tool, .. } = op {
        *tool = name.clone();
        *keep_tool = keep;
    }
}

/// `stored` as this run asks for it: the same solid, in this run's tree and under this run's names.
pub(super) fn as_asked(mut stored: Op, asked: &Op) -> Op {
    if let Op::Join { tool, keep_tool, .. } = asked {
        name_tool(&mut stored, tool, *keep_tool);
    }
    stored
}

/// A new solid's trail: `kind` of source and the source as it was sent.
pub(super) fn root_trail(kind: &str, source: &[u8]) -> Trail {
    trail_of(&[b"root", kind.as_bytes(), source])
}

/// The trail of step `id`, `op` as asked, on a solid with trail `parent`. `tool` is the trail of the solid a join takes.
/// The number counts, since faces and edges are named by it.
pub(super) fn step_trail(parent: &Trail, id: NodeId, op: &Op, tool: Option<&Trail>) -> Option<Trail> {
    if matches!(op, Op::Join { .. }) && tool.is_none() {
        return None;
    }
    Some(trail_of(&[b"step", parent, &id.to_le_bytes(), &asked_text(op)?, tool.map_or(&[][..], |tool| &tool[..])]))
}

/// The trail of a probe of `op` on a solid with trail `parent`, answered with a mesh at `preview` or none.
pub(super) fn probe_trail(parent: &Trail, op: &Op, tool: Option<&Trail>, preview: Option<u64>, display: bool) -> Option<Trail> {
    if matches!(op, Op::Join { .. }) && tool.is_none() {
        return None;
    }
    let shown = preview.map_or([0; 9], |chord| {
        let mut out = [1 + u8::from(display); 9];
        out[1..].copy_from_slice(&chord.to_le_bytes());
        out
    });
    Some(trail_of(&[b"probe", parent, &asked_text(op)?, tool.map_or(&[][..], |tool| &tool[..]), &shown]))
}

/// The trail of a step that took over the solid of `last`: a fold or an unfold, with its ops and numbers as sent.
pub(super) fn taken_trail(what: &str, last: &Trail, steps: &Value) -> Trail {
    trail_of(&[what.as_bytes(), last, steps.to_string().as_bytes()])
}

struct KeptBody {
    chord: u64,
    display: bool,
    body: Arc<BinObject>,
}

/// A probe that built: its answer, and what it built, for the apply that follows it.
#[derive(Clone)]
pub(super) struct KeptProbe {
    pub(super) op: Op,
    pub(super) built: Built,
    pub(super) head: String,
    pub(super) preview: Option<Arc<BinObject>>,
    pub(super) print: Option<Print>,
}

impl KeptProbe {
    fn bytes(&self) -> usize {
        solid_bytes(&self.built.kept) + self.head.len() + self.preview.as_ref().map_or(0, |body| body.bytes()) + 512
    }
}

fn solid_bytes(shape: &Shape) -> usize {
    let from = shape.face_from();
    let made = if from.is_empty() { shape.fingerprint().faces.max(0) as usize } else { from.iter().filter(|&&face| face < 0).count() };
    made * FACE_BYTES
}

/// One built step, or a new solid's root (no op).
pub(super) struct KeptStep {
    pub(super) op: Option<Op>,
    pub(super) shape: Shape,
    pub(super) owners: Vec<NodeId>,
    pub(super) report: Option<(&'static str, Value)>,
    /// The solid is counted where it was built; a step that took it, from another or from its own probe, adds only its answers.
    counted: bool,
    pub(super) print: Option<Print>,
    bodies: Vec<KeptBody>,
    cost_ms: f64,
    rank: Rank,
}

impl KeptStep {
    pub(super) fn new(op: Option<Op>, shape: Shape, owners: Vec<NodeId>, report: Option<(&'static str, Value)>) -> KeptStep {
        KeptStep { op, shape, owners, report, counted: true, print: None, bodies: Vec::new(), cost_ms: 0.0, rank: Rank::default() }
    }

    pub(super) fn printed(self, print: Option<Print>) -> KeptStep {
        KeptStep { print, ..self }
    }

    /// The same, when the solid is counted under another trail.
    pub(super) fn taken(self) -> KeptStep {
        KeptStep { counted: false, ..self }
    }

    fn bytes(&self) -> usize {
        let solid = if self.counted { solid_bytes(&self.shape) } else { 0 };
        solid + self.owners.len() * 4 + self.bodies.iter().map(|kept| kept.body.bytes()).sum::<usize>() + 512
    }
}

struct RankedProbe {
    probe: KeptProbe,
    cost_ms: f64,
    rank: Rank,
}

#[derive(Default)]
pub(super) struct Kept {
    pub(super) mode: KeptMode,
    /// How much memory it may take, when a test says so.
    pub(super) most: Option<usize>,
    steps: HashMap<Trail, KeptStep>,
    probes: HashMap<Trail, RankedProbe>,
    answers: HashMap<Trail, String>,
    bytes: usize,
    /// The recipe's run under way, as its calls number it, and how many runs there were.
    asked_run: u64,
    run: u64,
    /// What the last thing let go was worth.
    floor: f64,
    /// When the call under way began, or last kept something: what is built since then took this long.
    since: Option<Instant>,
    /// Steps handed back, and steps built, since the last `forget`.
    pub(super) reused: u64,
    pub(super) built: u64,
    /// `Verify`: what a step built again did not match, in words.
    pub(super) differs: Vec<String>,
}

impl Kept {
    pub(super) fn on(&self) -> bool {
        self.mode != KeptMode::Off
    }

    /// A call begins. `run`: the number of the recipe's run it is part of, which only grows.
    pub(super) fn begin(&mut self, run: Option<u64>) {
        self.since = Some(Instant::now());
        if let Some(asked) = run.filter(|&asked| asked > self.asked_run) {
            self.asked_run = asked;
            self.run += 1;
        }
    }

    /// The time since the call began or last kept something, in milliseconds.
    fn spent(&mut self) -> f64 {
        let now = Instant::now();
        let ms = self.since.map_or(0.0, |since| (now - since).as_secs_f64() * 1000.0);
        self.since = Some(now);
        ms
    }

    fn rank(&self, trail: &Trail, cost_ms: f64, bytes: usize) -> Rank {
        Rank { run: self.run, worth: self.floor + cost_ms.max(0.01) / bytes.max(1) as f64 * lot(trail) }
    }

    /// The step built before with this trail. It now counts as this run's.
    pub(super) fn step(&mut self, trail: &Trail) -> Option<&KeptStep> {
        if !self.on() {
            return None;
        }
        let step = self.steps.get(trail)?;
        let rank = self.rank(trail, step.cost_ms, step.bytes());
        let step = self.steps.get_mut(trail)?;
        step.rank = rank;
        Some(step)
    }

    /// What `Verify` compares the solid with when it is built again.
    pub(super) fn print(&self, shape: &Shape) -> Option<Print> {
        (self.mode == KeptMode::Verify).then(|| Print::of(shape))
    }

    pub(super) fn put(&mut self, trail: Trail, mut step: KeptStep) {
        if !self.on() {
            return;
        }
        step.cost_ms = self.spent();
        step.rank = self.rank(&trail, step.cost_ms, step.bytes());
        self.bytes += step.bytes();
        if let Some(old) = self.steps.insert(trail, step) {
            self.bytes = self.bytes.saturating_sub(old.bytes());
        }
    }

    pub(super) fn body(&mut self, trail: &Trail, chord: u64, display: bool) -> Option<Arc<BinObject>> {
        let step = self.step(trail)?;
        step.bodies.iter().find(|kept| kept.chord == chord && kept.display == display).map(|kept| Arc::clone(&kept.body))
    }

    /// The answer of a step that is kept, for the next time it is asked for.
    pub(super) fn put_body(&mut self, trail: &Trail, chord: u64, display: bool, body: &Arc<BinObject>) {
        let spent = self.spent();
        let Some(step) = self.steps.get_mut(trail) else {
            return;
        };
        step.cost_ms += spent;
        let more = body.bytes();
        let before = step.bytes();
        step.bodies.retain(|kept| kept.chord != chord || kept.display != display);
        step.bodies.push(KeptBody { chord, display, body: Arc::clone(body) });
        debug_assert!(step.bytes() <= before + more);
        self.bytes = (self.bytes + step.bytes()).saturating_sub(before);
    }

    pub(super) fn probe(&mut self, trail: &Trail) -> Option<&KeptProbe> {
        if !self.on() {
            return None;
        }
        let kept = self.probes.get(trail)?;
        let rank = self.rank(trail, kept.cost_ms, kept.probe.bytes());
        let kept = self.probes.get_mut(trail)?;
        kept.rank = rank;
        Some(&kept.probe)
    }

    pub(super) fn put_probe(&mut self, trail: Trail, probe: KeptProbe) {
        if !self.on() {
            return;
        }
        let (cost_ms, bytes) = (self.spent(), probe.bytes());
        let rank = self.rank(&trail, cost_ms, bytes);
        self.bytes += bytes;
        if let Some(old) = self.probes.insert(trail, RankedProbe { probe, cost_ms, rank }) {
            self.bytes = self.bytes.saturating_sub(old.probe.bytes());
        }
    }

    /// An answer that depends on `op` alone, made once.
    pub(super) fn answer(&mut self, what: &str, op: &Op, make: impl FnOnce() -> Result<String, String>) -> Result<String, String> {
        let Some(trail) = self.on().then(|| serde_json::to_vec(op).ok()).flatten().map(|text| trail_of(&[what.as_bytes(), &text])) else {
            return make();
        };
        if self.mode == KeptMode::On {
            if let Some(answer) = self.answers.get(&trail) {
                return Ok(answer.clone());
            }
        }
        let answer = make()?;
        if let Some(before) = self.answers.get(&trail).filter(|before| **before != answer) {
            self.differs.push(format!("{what}: {before} became {answer}"));
        }
        if self.answers.len() >= KEPT_ANSWERS {
            self.answers.clear();
        }
        self.answers.insert(trail, answer.clone());
        Ok(answer)
    }

    /// Everything goes: another project, or a test that starts afresh.
    pub(super) fn forget(&mut self) {
        *self = Kept { mode: self.mode, most: self.most, asked_run: self.asked_run, ..Kept::default() };
    }

    fn limit(&self) -> usize {
        self.most.unwrap_or_else(machine_limit)
    }

    pub(super) fn evict(&mut self) {
        let limit = self.limit();
        if self.bytes <= limit {
            return;
        }
        let mut out: Vec<(Rank, Trail)> = self
            .steps
            .iter()
            .map(|(trail, step)| (step.rank, *trail))
            .chain(self.probes.iter().map(|(trail, kept)| (kept.rank, *trail)))
            .collect();
        out.sort_unstable_by(|(a, _), (b, _)| first_out(a, b, self.run));
        // Down to nine tenths, so a full store does not sort itself at every step.
        for (rank, trail) in out {
            if self.bytes <= limit / 10 * 9 {
                break;
            }
            let gone = self.steps.remove(&trail).map(|step| step.bytes());
            let gone = gone.or_else(|| self.probes.remove(&trail).map(|kept| kept.probe.bytes()));
            self.bytes = self.bytes.saturating_sub(gone.unwrap_or(0));
            if rank.run + 1 >= self.run {
                self.floor = self.floor.max(rank.worth);
            }
        }
    }

    pub(super) fn stats(&self) -> Value {
        json!({
            "steps": self.steps.len(), "probes": self.probes.len(), "bytes": self.bytes, "limit": self.limit(), "answers": self.answers.len(),
            "reused": self.reused, "built": self.built, "differs": self.differs,
        })
    }
}
