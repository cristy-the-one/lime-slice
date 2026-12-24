/**
 * DE2b and DE2d (docs/plan-direct-edit.md). With Move chosen beside Edge, a drag of an edge moves it; with Tilt, one of its
 * ends goes and the other stays. The drag, the box and the settling are `src/app/placing.ts`; `src/app/edge-drag.ts` owns
 * the hover, the keys and Tab, and hands a move over to this.
 */

import { type EdgeMover, type MoverRefusal, type MoverSolid, moverNumbers, placeEdge, readMover, tiltMover } from "../interact/edge-move";
import type { Vec3 } from "../model-drag";
import type { MoveEdgesOp } from "../model-tree";
import type { EdgeDragEvent } from "../model-view";
import { mountPlacing, type PlacingHost } from "./placing";

export type EdgeMoveHost = PlacingHost & { moverSolid(): MoverSolid | null };

export interface EdgeMoveControl {
  /** Why `edge` cannot be moved, or tilted about `stay`, or null. */
  refusal(edge: number, stay: Vec3 | null): string | null;
  /** A drag of the lit edge, from the press on. With `stay`, that end keeps its place. */
  drag(ev: EdgeDragEvent, edge: number | null, stay: Vec3 | null): void;
  /** The numbers for `edge`, in the box: 0 for a new move, or the ones of the step being edited. False when it cannot be moved. */
  open(edge: number, op: MoveEdgesOp | null, stay: Vec3 | null): boolean;
  /** The box, once it was opened. */
  box(): HTMLElement | null;
  holding(): boolean;
  /** The edge being moved, or whose box is open. */
  edge(): number | null;
  /** The end of it that stays, while it is tilted. */
  stay(): Vec3 | null;
  editing(): boolean;
  /** Drop the move. `quiet` leaves the readout to whoever called. */
  cancel(quiet?: boolean): void;
}

export function mountEdgeMove(host: EdgeMoveHost): EdgeMoveControl {
  const placing = mountPlacing(host);
  /** Reading an edge looks at the whole mesh, so it is done once per edge of each solid. */
  const known = new WeakMap<object, Map<string, EdgeMover | MoverRefusal>>();

  function read(edge: number, stay: Vec3 | null): { solid: MoverSolid; mover: EdgeMover | MoverRefusal } | null {
    const solid = host.moverSolid();
    if (!solid) return null;
    const key = solid.positions as unknown as object;
    let rows = known.get(key);
    if (!rows) known.set(key, (rows = new Map()));
    const name = `${edge} ${stay ?? ""}`;
    let mover = rows.get(name);
    if (!mover) rows.set(name, (mover = stay ? tiltMover(solid, edge, stay) : readMover(solid, edge)));
    return { solid, mover };
  }

  /** The held edge, which a second press goes on with, or this one. */
  function thing(edge: number | null, stay: Vec3 | null) {
    const held = placing.held();
    if (held) return held.id === String(edge) ? held : null;
    const found = edge == null ? null : read(edge, stay);
    return found && !("reason" in found.mover) ? placeEdge(found.mover, found.solid) : null;
  }

  return {
    refusal(edge, stay) {
      const mover = read(edge, stay)?.mover;
      return mover && "reason" in mover ? mover.reason : null;
    },
    drag(ev, edge, stay) {
      placing.drag(ev, ev.phase === "down" ? thing(edge, stay) : null);
    },
    box: placing.box,
    open(edge, op, stay) {
      const found = read(edge, stay);
      if (!found || "reason" in found.mover) return false;
      return placing.open(placeEdge(found.mover, found.solid), op ? moverNumbers(found.mover, op.offset) : [0, 0], op != null);
    },
    holding: placing.holding,
    edge: () => (placing.held() ? Number(placing.held()!.id) : null),
    stay: () => placing.held()?.pin ?? null,
    editing: placing.editing,
    cancel: placing.cancel,
  };
}
