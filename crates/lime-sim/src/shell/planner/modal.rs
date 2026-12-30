//! A plan whose goal is read from the lowest modes, not the stiffness: the
//! lowest natural frequency, or the buckling load factor.
//!
//! The direction field is the curvature of the lowest mode (of the whole
//! cluster, when the next values sit within its gap). The score is the rise
//! in what the goal reads per added volume. A repeated cluster is scored by
//! the lower eigenvalue of the projected pair, and the shortlist is re-solved
//! exactly.
//!
//! Loose ends are left where the trace stopped. They are listed, not
//! extended or closed, and every rib stays at full height. The result's
//! notes say so (`frequency.rs`, `buckling.rs`).

use std::time::Instant;

use rayon::prelude::*;

use super::select::{network_volume, rank_candidates, CandChain, DRib};
use super::trace;
use super::{
    bare_plan, buckling, cases_of, draft_lost_notes, edge_caps, frequency, planned_ribs, response_of,
    restrictions, BucklingFactor, Clean, FrequencyHz, GRib, Goal, LooseEnd, LooseEndReason, PlanStage,
    PlanStats, Reporter, RibEndKind, RibPlan, RibPlanRequest, TARGET_FLOOR,
};
use crate::error::SimError;
use crate::shell::model::PreparedRib;
use crate::shell::modes::cluster_count;
use crate::shell::{LoadCase, Rib, ShellHold, ShellMesh, ShellModel, ShellResult};

/// How many modes to ask for. A repeated pair is two; a few more keep a
/// near-null from hiding it.
const MODES: usize = 4;

/// What the lowest modes are solved for.
pub(super) enum Ask {
    /// Natural frequencies at this density. The loads do not enter.
    Frequency(f64),
    /// Load factors against this case, on this mesh.
    Buckling(LoadCase),
}

/// The lowest modes, lowest first.
pub(super) struct Found {
    /// ω², or the load factors.
    values: Vec<f64>,
    vectors: Vec<Vec<f64>>,
    /// What a gain is measured in: ω, or the load factor.
    lead: f64,
    /// What a result quotes: Hz, or the load factor.
    pub quoted: f64,
    /// Buckling's metric and the static solve under it; the mass is made when it is needed.
    metric: Option<Vec<f64>>,
    under: Option<ShellResult>,
    seconds: f64,
}

impl Ask {
    pub(super) fn lowest(&self, model: &mut ShellModel, count: usize) -> Result<Found, SimError> {
        Ok(match self {
            Ask::Frequency(density) => {
                let set = model.lowest_modes(*density, count)?;
                let (lead, quoted) = set.modes.first().map_or((0.0, 0.0), |m| (m.omega2.sqrt(), m.hz));
                let (values, vectors) = set.modes.into_iter().map(|m| (m.omega2, m.vector)).unzip();
                Found { values, vectors, lead, quoted, metric: None, under: None, seconds: set.seconds }
            }
            Ask::Buckling(case) => {
                let (set, metric, under) = model.buckling_state(case, count)?;
                let lead = set.modes[0].lambda;
                let (values, vectors) = set.modes.into_iter().map(|m| (m.lambda, m.vector)).unzip();
                Found { values, vectors, lead, quoted: lead, metric: Some(metric), under: Some(under), seconds: set.seconds }
            }
        })
    }

    fn metric(&self, model: &ShellModel, found: &mut Found) -> Vec<f64> {
        match self {
            Ask::Frequency(density) => model.mass_upper(*density, true),
            Ask::Buckling(_) => found.metric.take().unwrap_or_default(),
        }
    }

    /// Whether `lead` is enough: a frequency goal asks for a ratio, a buckling goal for a load factor.
    fn met(&self, lead: f64, first: f64, factor: f64) -> bool {
        match self {
            Ask::Frequency(_) => lead / first >= factor,
            Ask::Buckling(_) => lead + 1e-9 >= factor,
        }
    }

    /// Tell the caller about the rib just taken, and how far along the goal it is.
    fn report(&self, rep: &Reporter, pos: &[[f64; 3]], design: &[DRib], lead: f64, first: f64, factor: f64) {
        let ratio = if first > 0.0 { lead / first } else { 1.0 };
        let (at, from) = match self {
            Ask::Frequency(_) => (ratio, 1.0),
            Ask::Buckling(_) => (lead, first),
        };
        let within = if factor > from { ((at - from) / (factor - from)).clamp(0.0, 1.0) } else { 1.0 };
        rep.stage(PlanStage::Select, within);
        let Some(last) = design.last() else { return };
        match self {
            Ask::Frequency(_) => rep.rib_added(last, pos, design, Some(ratio), None),
            Ask::Buckling(_) => rep.rib_added(last, pos, design, None, Some(lead)),
        }
    }
}

pub(crate) fn plan(req: &RibPlanRequest, rep: &Reporter, started: Instant) -> Result<RibPlan, SimError> {
    let (factor, on) = match req.goal {
        Goal::Frequency { factor } => (factor, None),
        Goal::Buckling { factor, on } => (factor, Some(on.unwrap_or(0))),
        _ => return Err(SimError::new("Not a frequency or a buckling goal.")),
    };
    let ask_of = |cases: &[LoadCase]| match on {
        None => Ok(Ask::Frequency(req.material.density.expect("check() required a density"))),
        Some(idx) => cases
            .get(idx)
            .cloned()
            .map(Ask::Buckling)
            .ok_or_else(|| SimError::new("A buckling goal names a load case the request does not have.")),
    };
    let mut stats = PlanStats {
        input_triangles: req.mesh.triangles.len(),
        ..PlanStats::default()
    };
    let rules = &req.rules;
    let mut s0 = super::surface::Surface::new(&req.mesh, rules.clearance.as_deref());
    s0.creases = req.options.creases;
    // A frequency goal does not use the loads. They are solved once, afterwards,
    // so the result can quote a stiffness factor beside the frequency.
    let cases0 = cases_of(req);
    let ask0 = ask_of(&cases0)?;

    let t = Instant::now();
    rep.stage(PlanStage::BareSolve, 0.0);
    let holds0 = super::resolve_holds(&s0, &req.holds);
    let mut model0 = ShellModel::new(req.mesh.clone(), req.material, &holds0, req.options.shell())?;
    model0.set_threads(1);
    let mut bare = ask0.lowest(&mut model0, MODES)?;
    stats.seconds.bare = t.elapsed().as_secs_f64();
    stats.seconds.solver += bare.seconds;
    stats.solves += 1;
    // The wall alone: a plan cancelled before its first rib.
    let quoted = bare.quoted;
    let under = bare.under.take();
    let alone = |stats: PlanStats| Ok(stopped_bare(req, quoted, under.as_ref(), stats, started, rep));
    if rep.cancelled() {
        return alone(stats);
    }
    if on.is_some() && bare.lead + 1e-9 >= factor {
        let solved = model0.solve_cases_light(&cases0, false)?;
        stats.solves += 1;
        return Ok(RibPlan {
            goal_met: !rep.cancelled(),
            stopped_early: rep.cancelled(),
            buckling_factor: Some(buckling_factor(req, [quoted; 2])),
            notes: buckling::notes([quoted; 2], factor, None, true, req.vent),
            ..bare_plan(req, response_of(&solved), deflections(&solved), stats, started, rep)
        });
    }

    let t = Instant::now();
    rep.stage(PlanStage::Field, 0.0);
    let shapes = mode_results(&model0, &mut bare, &ask0)?;
    let field = super::field::Field::new(&s0, &shapes, req.options.field_alpha, &vec![1.0; shapes.len()]);
    let zones = restrictions(&s0, &req.zones, req.hole_rim_margin, rules.min_height);
    let blocked0 = zones.blocked.clone();
    stats.seconds.field = t.elapsed().as_secs_f64();
    drop(model0);

    if rep.cancelled() {
        return alone(stats);
    }
    let t = Instant::now();
    rep.stage(PlanStage::Trace, 0.0);
    let trace_rules = trace::TraceRules {
        spacing: rules.min_spacing,
        min_length: rules.min_length,
        tolerance: req.options.simplify_tolerance,
    };
    let tracer = trace::Tracer {
        s: &s0,
        field: &field,
        blocked: &blocked0,
        rules: &trace_rules,
        max_length: 4.0 * super::bbox_diagonal(&req.mesh.vertices),
    };
    let traced = tracer.candidates();
    stats.candidates = traced.len();
    stats.seconds.trace = t.elapsed().as_secs_f64();
    if rep.cancelled() {
        return alone(stats);
    }

    let t = Instant::now();
    rep.stage(PlanStage::Embed, 0.0);
    let (cands, mesh1, holds1, pos, cases1) = embed(req, &s0, &zones, &traced, &cases0)?;
    stats.embedded_candidates = cands.len();
    stats.embedded_triangles = mesh1.triangles.len();
    stats.seconds.embed = t.elapsed().as_secs_f64();
    if rep.cancelled() {
        return alone(stats);
    }

    let mut model = ShellModel::new(mesh1, req.material, &holds1, req.options.shell())?;
    model.set_threads(1);
    let ask1 = ask_of(&cases1)?;
    let workers = match req.options.workers {
        0 => std::thread::available_parallelism()
            .map_or(1, |n| n.get())
            .min(8),
        n => n,
    };

    // Selection, then the clean mesh. Ask again, a little higher, only when
    // selection itself reached this ask and the clean mesh did not. A miss
    // from the gain floor or an empty pool is the same design at any higher
    // ask, so that path stops once.
    let mut asked = factor;
    let mut gribs: Vec<GRib> = Vec::new();
    let mut clean: Option<Clean> = None;
    let mut shown = [0.0, 0.0];
    let mut got = 1.0;
    let mut unreached: Option<f64> = None;
    for attempt in 0..3 {
        if rep.cancelled() {
            break;
        }
        rep.stage(PlanStage::Select, 0.0);
        let t = Instant::now();
        let grown = grow(&mut model, &cands, &pos, &ask1, asked, workers, req, rep)?;
        stats.seconds.select += t.elapsed().as_secs_f64();
        if on.is_some() {
            stats.seconds.solver += grown.eigen_s;
            stats.solves += grown.solves;
        }
        // Cancel before any rib: the bare wall. A partial design gets one
        // clean solve, then stops.
        if grown.stopped && grown.design.is_empty() {
            return alone(stats);
        }
        let design = grown.design;
        gribs = design
            .iter()
            .map(|d| GRib {
                points: d.chain.iter().map(|&v| pos[v as usize]).collect(),
                heights: d.heights(),
                d: d.clone(),
            })
            .collect();
        // The stiffness solve is not the goal; it fills the compliance and
        // the stiffness factor.
        let mut solved = super::clean_solve(req, &s0, &cases0, &gribs)?;
        stats.solves += 2;
        let ask = ask_of(&solved.cases)?;
        let (bare, ribbed) = solved.modal_pair(|model| ask.lowest(model, 1))?;
        stats.seconds.solver += bare.seconds + ribbed.seconds;
        if on.is_some() {
            stats.solves += 2;
        }
        shown = [bare.quoted, ribbed.quoted];
        got = if on.is_some() {
            shown[1]
        } else if shown[0] > 0.0 {
            shown[1] / shown[0]
        } else {
            1.0
        };
        stats.selection_factor = got;
        clean = Some(solved);
        if grown.stopped || got + 1e-9 >= factor {
            break;
        }
        if !grown.reached || design.is_empty() {
            unreached = Some(got);
            break;
        }
        asked = (asked * (factor / got.max(1e-9)) * 1.002).max(asked + 1e-6);
        stats.clean_retries = attempt + 1;
    }
    let Some(clean) = clean else {
        return alone(stats);
    };

    let ribs = planned_ribs(&clean, &gribs, rules.side);
    // Ends the trace left in mid-wall. They are not extended or closed.
    let mut loose_ends = Vec::new();
    for (k, ends) in clean.ends.iter().enumerate() {
        let points = &ribs[k].points;
        for (end, point) in [(0, points[0]), (1, *points.last().expect("points"))] {
            if ends[end] == RibEndKind::Free {
                loose_ends.push(LooseEnd { rib: k, end, point, reason: LooseEndReason::Open });
            }
        }
    }
    stats.loose_ends.before = loose_ends.len();
    stats.loose_ends.after = loose_ends.len();
    let mut notes = if on.is_some() {
        buckling::notes(shown, factor, unreached, ribs.is_empty(), req.vent)
    } else {
        frequency::notes(unreached, !req.load_cases.is_empty(), req.vent)
    };
    notes.extend(draft_lost_notes(&ribs));
    let plan = bare_plan(req, clean.bare, clean.case_deflection_mm, stats, started, rep);
    Ok(RibPlan {
        ribs,
        rib_volume_mm3: clean.volume,
        ribbed: clean.ribbed,
        stiffness_factor: clean.factor,
        case_factors: clean.case_factors,
        goal_met: got + 1e-9 >= factor && !rep.cancelled(),
        stopped_early: rep.cancelled(),
        loose_ends,
        mesh: clean.mesh,
        frequency_hz: on.is_none().then_some(FrequencyHz { bare: shown[0], ribbed: shown[1] }),
        frequency_factor: on.is_none().then_some(got),
        buckling_factor: on.is_some().then(|| buckling_factor(req, shown)),
        notes,
        ..plan
    })
}

fn buckling_factor(req: &RibPlanRequest, [bare, ribbed]: [f64; 2]) -> BucklingFactor {
    let case_index = match req.goal {
        Goal::Buckling { on, .. } => on,
        _ => None,
    };
    BucklingFactor { bare, ribbed, case_index }
}

fn deflections(solved: &[ShellResult]) -> Vec<[f64; 2]> {
    solved.iter().map(|r| [r.max_deflection; 2]).collect()
}

/// The wall alone, for a plan that was cancelled. A buckling plan has solved its
/// case (`under`); a frequency plan has no compliance to quote yet.
fn stopped_bare(
    req: &RibPlanRequest,
    quoted: f64,
    under: Option<&ShellResult>,
    stats: PlanStats,
    started: Instant,
    rep: &Reporter,
) -> RibPlan {
    let count = req.load_cases.len().max(1);
    let deflection = under.map_or(0.0, |r| r.max_deflection);
    let plan = bare_plan(req, response_of(under), vec![[deflection; 2]; count], stats, started, rep);
    match under {
        Some(_) => RibPlan {
            buckling_factor: Some(buckling_factor(req, [quoted; 2])),
            notes: buckling::ideal_notes(req.vent),
            ..plan
        },
        None => RibPlan {
            frequency_hz: Some(FrequencyHz { bare: quoted, ribbed: quoted }),
            frequency_factor: Some(1.0),
            notes: frequency::notes(None, !req.load_cases.is_empty(), req.vent),
            ..plan
        },
    }
}

/// The curvature of the lowest cluster, normalised in the ask's metric, as shell
/// results the direction field already knows how to read.
pub(super) fn mode_results(model: &ShellModel, found: &mut Found, ask: &Ask) -> Result<Vec<ShellResult>, SimError> {
    let metric = ask.metric(model, found);
    let n = cluster_count(&found.values).max(1);
    let mut out = Vec::with_capacity(n);
    for vector in found.vectors.iter().take(n) {
        let scale = model.mass_inner(&metric, vector, vector).abs().sqrt();
        let scale = if scale > 0.0 { 1.0 / scale } else { 1.0 };
        let v: Vec<f64> = vector.iter().map(|x| x * scale).collect();
        out.push(model.result_of_free(&v)?);
    }
    Ok(out)
}

type Embedded = (Vec<CandChain>, ShellMesh, Vec<ShellHold>, Vec<[f64; 3]>, Vec<LoadCase>);

/// The candidates cut into the wall, and the wall's loads on that mesh. No
/// extension stubs: loose ends are neither extended nor closed.
fn embed(
    req: &RibPlanRequest,
    s0: &super::surface::Surface,
    zones: &super::Restrictions,
    traced: &[trace::Candidate],
    cases0: &[LoadCase],
) -> Result<Embedded, SimError> {
    let rules = &req.rules;
    let mut s1 = s0.clone();
    let ids: Vec<Option<usize>> = traced.iter().map(|c| s1.embed_polyline(&c.points)).collect();
    let mut cands = Vec::new();
    for (i, c) in traced.iter().enumerate() {
        let Some(id) = ids[i] else { continue };
        let chain = s1.chains[id].clone();
        if s1.chain_length(&chain) < rules.min_length {
            continue;
        }
        let caps = edge_caps(&s1, &chain, &zones.cap, rules.max_height);
        if caps.iter().all(|&h| h < rules.min_height) {
            continue;
        }
        cands.push(CandChain {
            chain,
            caps,
            family: c.family,
            stub: [None, None],
        });
    }
    let cases = super::remap_cases(&s1, cases0, req.mesh.triangles.len());
    let mesh = s1.to_mesh();
    let holds = super::resolve_holds(&s1, &req.holds);
    let pos = s1.pos.clone();
    Ok((cands, mesh, holds, pos, cases))
}

/// What [`grow`] accepted, and whether the goal met the ask before the
/// candidates or the gain floor ran out.
#[derive(Default)]
struct Grown {
    design: Vec<DRib>,
    reached: bool,
    /// The caller cancelled. An empty design is the shell alone; a partial
    /// one is solved once and not asked again.
    stopped: bool,
    eigen_s: f64,
    solves: usize,
}

#[allow(clippy::too_many_arguments)]
fn grow(
    model: &mut ShellModel,
    cands: &[CandChain],
    pos: &[[f64; 3]],
    ask: &Ask,
    factor: f64,
    workers: usize,
    req: &RibPlanRequest,
    rep: &Reporter,
) -> Result<Grown, SimError> {
    let (rules, side) = (&req.rules, req.rules.side);
    let mut out = Grown::default();
    // Cancel at the Select stage, before this solve: nothing was chosen.
    if rep.cancelled() {
        out.stopped = true;
        return Ok(out);
    }
    let rib_of = |i: usize| DRib {
        chain: cands[i].chain.clone(),
        caps: cands[i].caps.clone(),
        height: rules.max_height,
        width: rules.width,
        profile: rules.profile,
        family: cands[i].family,
        cand: i,
        gain: 0.0,
        id: i,
    };
    // The model arrives with no ribs. Clearing them drops a factor, so the
    // bare modes are solved once, after that, and reused for the first round.
    model.set_ribs(Vec::new())?;
    let first = ask.lowest(model, MODES)?;
    out.eigen_s = first.seconds;
    out.solves = 1;
    let lead0 = first.lead;
    let mut lead = lead0;
    let mut pending = Some(first);
    let mut used = vec![false; cands.len()];
    let mut first_eff: Option<f64> = None;
    let w_count = workers.max(1);
    let mut pool_models: Vec<ShellModel> = (0..w_count)
        .map(|_| {
            let mut m = model.clone_bare();
            m.set_threads(1);
            m
        })
        .collect();
    // Precompute each candidate's layout, beam stiffnesses, and factored Kψψ once.
    let prepared: Vec<Option<Result<Vec<PreparedRib>, SimError>>> = (0..cands.len())
        .into_par_iter()
        .map(|i| {
            let d = rib_of(i);
            if d.heights().iter().all(|&h| h < rules.min_height) {
                return None;
            }
            Some(d.solver_ribs(side).iter().map(|r| model.prepare_rib(r)).collect())
        })
        .collect();
    for _round in 0..cands.len() {
        if rep.cancelled() {
            out.stopped = true;
            return Ok(out);
        }
        if ask.met(lead, lead0, factor) {
            break;
        }
        let mut modes = match pending.take() {
            Some(ready) => ready,
            None => {
                let found = ask.lowest(model, MODES)?;
                out.eigen_s += found.seconds;
                out.solves += 1;
                found
            }
        };
        lead = modes.lead;
        if ask.met(lead, lead0, factor) {
            break;
        }
        let metric = ask.metric(model, &mut modes);
        let nclus = cluster_count(&modes.values).max(1);
        modes.vectors.truncate(nclus);
        let vectors = modes.vectors;
        let gram = model.mass_gram(&vectors, &metric);
        let design = &out.design;
        let base_volume = network_volume(pos, design);
        let mut pool: Vec<(f64, usize, f64)> = (0..cands.len())
            .into_par_iter()
            .filter(|&i| !used[i])
            .filter_map(|i| {
                if rep.cancelled() {
                    return None;
                }
                let preps_res = prepared[i].as_ref()?;
                let mut trial = design.clone();
                trial.push(rib_of(i));
                let dv = network_volume(pos, &trial) - base_volume;
                if dv <= 0.0 {
                    return None;
                }
                match preps_res {
                    Ok(preps) => match model.cluster_shift_prepared(preps, &vectors, &gram) {
                        Ok(shift) => Some(Ok((shift / dv, i, dv))),
                        Err(e) => Some(Err(e)),
                    },
                    Err(e) => Some(Err(e.clone())),
                }
            })
            .collect::<Result<Vec<_>, _>>()?;
        if rep.cancelled() {
            out.stopped = true;
            return Ok(out);
        }
        if pool.is_empty() {
            break;
        }
        rank_candidates(&mut pool, req.options.shortlist);
        let base_ribs: Vec<Rib> = design.iter().flat_map(|r| r.solver_ribs(side)).collect();
        let trials: Vec<(usize, f64, DRib, Vec<Rib>)> = pool
            .iter()
            .map(|&(_, i, dv)| {
                let d = rib_of(i);
                let mut built = base_ribs.clone();
                built.extend(d.solver_ribs(side));
                (i, dv, d, built)
            })
            .collect();
        let mut last_qs = vec![None::<usize>; w_count];
        type TrialEval = (usize, Result<(f64, f64), SimError>);
        let mut evals: Vec<TrialEval> = pool_models
            .par_iter_mut()
            .zip(last_qs.par_iter_mut())
            .enumerate()
            .flat_map_iter(|(k, (m, last_q))| {
                let mut done = Vec::new();
                for (q, (_, _, _, built)) in trials.iter().enumerate() {
                    if q % w_count != k {
                        continue;
                    }
                    if rep.cancelled() {
                        break;
                    }
                    let res = m.set_ribs(built.clone()).and_then(|()| {
                        let got = ask.lowest(m, 1)?;
                        Ok((got.lead, got.seconds))
                    });
                    *last_q = Some(q);
                    done.push((q, res));
                }
                done
            })
            .collect();
        if rep.cancelled() {
            out.stopped = true;
            return Ok(out);
        }
        evals.sort_by_key(|x| x.0);
        let mut best: Option<(f64, usize, usize, DRib, f64)> = None;
        for (q, res) in evals {
            let (w, sec) = res?;
            out.eigen_s += sec;
            out.solves += 1;
            let (i, dv, d, _) = &trials[q];
            let eff = (w - lead) / *dv;
            if best.as_ref().is_none_or(|b| eff > b.0) {
                best = Some((eff, q, *i, d.clone(), w));
            }
        }
        let Some((eff, best_q, i, mut d, w)) = best else {
            break;
        };
        if eff <= 0.0 {
            break;
        }
        if let Some(first) = first_eff {
            if eff < TARGET_FLOOR * first {
                break;
            }
        } else {
            first_eff = Some(eff);
        }
        used[i] = true;
        d.gain = (w - lead) / lead0.max(1e-30);
        lead = w;
        out.design.push(d);
        // Reuse the winning worker's model (already factored with this rib) when
        // it was the last trial solved on that worker.
        let wk = best_q % w_count;
        if last_qs[wk] == Some(best_q) {
            std::mem::swap(model, &mut pool_models[wk]);
        } else {
            let with: Vec<Rib> = out.design.iter().flat_map(|r| r.solver_ribs(side)).collect();
            model.set_ribs(with)?;
        }
        ask.report(rep, pos, &out.design, lead, lead0, factor);
    }
    out.reached = ask.met(lead, lead0, factor);
    Ok(out)
}
