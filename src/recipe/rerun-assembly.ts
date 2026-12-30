/**
 * --- Recipe API 1.16 (docs/plan-plugin-recipes.md, stage 2). A recipe that assembles the parts it made, run again with
 * new values: the new parts take the old parts' handles (the MCP session's `takeOver`), so the assemblies the new run
 * built name the old handles too, and they take the place of the old run's: one assembly, the old one's id and name,
 * with the new run's offsets, joints and couplings. A part the run did not make, which someone put in that assembly
 * after the run (a frame the train was mounted on), stays where it was, and so does the link that mounts a part of the
 * run on it. A fit says something about two parts, not how the run put them together, so one a person set stays, also
 * between two parts of the run; where the recipe names another kind, the recipe's stands. One the run before had said
 * (`said`) and this one does not goes.
 */
import { fitOf, freshAssemblyId, freshRows, withBearings, withClosures, withCouplings, withFits, withSprings, type Assembly, type BearingSeat, type Closure, type Coupling, type Fit, type GearRef, type Member, type SpringSeats } from "../assembly.ts";

/** `coupling` with every object it names passed through `to`. */
function renamedCoupling(coupling: Coupling, to: (id: string) => string): Coupling {
  return {
    ...coupling,
    driver: to(coupling.driver),
    driven: to(coupling.driven),
    // A found mesh names its two gears; a declared coupling (ratio, winch, ratchet, clutch) has none, and a ratchet
    // may name the part its click is.
    ...(coupling.gears ? { gears: [{ ...coupling.gears[0], object: to(coupling.gears[0].object) }, { ...coupling.gears[1], object: to(coupling.gears[1].object) }] as [GearRef, GearRef] } : {}),
    ...(coupling.click ? { click: { ...coupling.click, object: to(coupling.click.object) } } : {}),
    ...(coupling.carrier ? { carrier: { ...coupling.carrier, body: to(coupling.carrier.body) } } : {}),
  };
}

/** Whether `coupling` names one of `ids`. */
function names(coupling: Coupling, ids: ReadonlySet<string>): boolean {
  return [coupling.driver, coupling.driven, ...(coupling.gears ?? []).map((gear) => gear.object), ...(coupling.click ? [coupling.click.object] : []), ...(coupling.carrier ? [coupling.carrier.body] : [])].some((id) => ids.has(id));
}

/** `closure` with both of its members passed through `to`. */
function renamedClosure(closure: Closure, to: (id: string) => string): Closure {
  return { ...closure, a: { ...closure.a, member: to(closure.a.member) }, b: { ...closure.b, member: to(closure.b.member) } };
}

const renamedSpring = (row: SpringSeats, to: (id: string) => string): SpringSeats => ({ ...row, spring: to(row.spring), from: { ...row.from, member: to(row.from.member) }, to: { ...row.to, member: to(row.to.member) } });
const renamedBearing = (row: BearingSeat, to: (id: string) => string): BearingSeat => ({ ...row, bearing: to(row.bearing), inner: to(row.inner) });

/**
 * The loops of `before` a rerun left out of `after`: no loop goes without a word. Two loops are the same when they join
 * the same two parts, whichever is named first. `run` holds the parts of the old run. A loop between two of them, one of
 * which the recipe no longer makes, went with that part, which the reply names; it is not in the list.
 */
export function lostLoops(before: readonly Closure[], after: readonly Assembly[], run: ReadonlySet<string>): Closure[] {
  const pair = (row: Closure) => [row.a.member, row.b.member].sort().join(" ");
  const left = new Map<string, number>();
  for (const row of after.flatMap((assembly) => assembly.closures ?? [])) left.set(pair(row), (left.get(pair(row)) ?? 0) + 1);
  const here = new Set(after.flatMap((assembly) => assembly.members.map((member) => member.object)));
  return before.filter((row) => {
    const n = left.get(pair(row)) ?? 0;
    if (n > 0) {
      left.set(pair(row), n - 1);
      return false;
    }
    const ends = [row.a.member, row.b.member];
    return !ends.every((id) => run.has(id)) || ends.every((id) => here.has(id));
  });
}

/** What a rerun dropped, by the parts' names, or null when it dropped nothing. */
export function lostLoopsSentence(lost: readonly Closure[], nameOf: (id: string) => string): string | null {
  if (!lost.length) return null;
  const rows = lost.map((row) => `${nameOf(row.a.member)} to ${nameOf(row.b.member)}`).join(", ");
  return `The rerun dropped ${lost.length === 1 ? "a loop" : `${lost.length} loops`} the recipe does not close: ${rows}.`;
}

/**
 * The assemblies after a rerun handed each new part (`renamed`'s keys) the handle of the old one it replaces (its
 * values). Unchanged when the run built no assembly of its own. `lostLoops` says which loops it left out.
 */
export function rerunAssemblies(assemblies: readonly Assembly[], renamed: ReadonlyMap<string, string>, said: readonly Fit[] = []): Assembly[] {
  const to = (id: string) => renamed.get(id) ?? id;
  const fresh = new Set(assemblies.filter((row) => row.members.some((member) => renamed.has(member.object))));
  if (fresh.size === 0) return [...assemblies];
  let out = assemblies.filter((row) => !fresh.has(row));
  for (const built of fresh) {
    const members: Member[] = built.members.map((member) => ({ ...member, object: to(member.object), parent: member.parent === null ? null : to(member.parent) }));
    const ids = new Set(members.map((member) => member.object));
    const couplings = (built.couplings ?? []).map((row) => renamedCoupling(row, to));
    const closures = (built.closures ?? []).map((row) => renamedClosure(row, to));
    const old = out.filter((row) => row.members.some((member) => ids.has(member.object)));
    let next: Assembly = withClosures(withCouplings({ id: old[0]?.id ?? built.id, name: old[0]?.name ?? built.name, members }, couplings), closures);
    next = withBearings(withSprings(next, built.springs?.map((row) => renamedSpring(row, to))), built.bearings?.map((row) => renamedBearing(row, to)));
    next = withFits(next, built.fits?.map((row) => ({ ...row, a: to(row.a), b: to(row.b) })));
    for (const row of old) {
      // A part of the run that hung on a part from outside it keeps that link; the outside parts stay as they were.
      const kept = new Map(row.members.filter((member) => ids.has(member.object) && member.parent !== null && !ids.has(member.parent)).map((member) => [member.object, member]));
      const others = row.members.filter((member) => !ids.has(member.object));
      // A loop the run did not make again stays when both of its members are still there: one between outside parts, or
      // from a part of the run to an outside part. A loop between two parts of the run is the new run's to close.
      const have = new Set([...next.members.map((member) => member.object), ...others.map((member) => member.object)]);
      const here = (...parts: string[]) => parts.every((id) => have.has(id));
      const closed = freshRows(next.closures, (row.closures ?? []).filter(({ a, b }) => here(a.member, b.member) && !(ids.has(a.member) && ids.has(b.member))));
      // A spring or a bearing the run left unseated keeps the seat it was given by hand.
      const sprung = freshRows(next.springs, (row.springs ?? []).filter((seat) => here(seat.spring, seat.from.member, seat.to.member) && !next.springs?.some((other) => other.spring === seat.spring)));
      const borne = freshRows(next.bearings, (row.bearings ?? []).filter((seat) => here(seat.bearing, seat.inner) && !next.bearings?.some((other) => other.bearing === seat.bearing)));
      const fits: Fit[] = [...(next.fits ?? []), ...(row.fits ?? []).filter((fit) => here(fit.a, fit.b) && !fitOf(next, fit.a, fit.b) && fitOf({ fits: [...said] }, fit.a, fit.b)?.kind !== fit.kind)];
      next = withClosures(withCouplings({ ...next, members: [...next.members.map((member) => kept.get(member.object) ?? member), ...others] }, [...(next.couplings ?? []), ...(row.couplings ?? []).filter((coupling) => !names(coupling, ids))]), closed);
      next = withFits(withBearings(withSprings(next, sprung), borne), fits);
    }
    const at = old.length ? out.indexOf(old[0]!) : out.length;
    out = [...out.slice(0, at).filter((row) => !old.includes(row)), next, ...out.slice(at).filter((row) => !old.includes(row))];
  }
  return out;
}

/**
 * --- docs/plan-plugin-recipes.md, section 6.4. The window's rebuild of a run that made several parts: the new run's
 * parts (`made`, in the order it made them) take the old parts' handles (`old`, in the order the run made them, which is
 * their plate order), one for one, and the assemblies the new run built (`built`, naming the new ids) take the place of
 * the old run's in `live`. Refused, with the two counts, when the new values make a different number of parts.
 */
export function rerunSet(old: readonly string[], made: readonly string[], live: readonly Assembly[], built: readonly Assembly[]): { renamed: Map<string, string>; assemblies: Assembly[] } | { made: number; had: number } {
  if (made.length !== old.length) return { made: made.length, had: old.length };
  const renamed = new Map(made.map((id, i) => [id, old[i]!] as const));
  // A built assembly whose id the project has is renewed first, in case no old assembly takes it in (`rerunAssemblies`
  // gives a merged one the old one's id).
  const all: Assembly[] = [...live];
  for (const row of built) all.push(all.some((other) => other.id === row.id) ? { ...row, id: freshAssemblyId([...all, ...built]) } : row);
  return { renamed, assemblies: rerunAssemblies(all, renamed) };
}
