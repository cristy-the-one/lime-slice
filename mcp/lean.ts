/**
 * The lean form of a reply, as a chat reads it. A recipe, a kept plugin and the app's own recipe calls read the
 * replies the shared code builds (src/modeling/model-calls.ts) and must replay byte for byte, so nothing is trimmed
 * there: the session trims the answer of a call made from the chat (and of a plan's step, in the plan's reply) here,
 * after the call ran. `full: true` on the call, or LIME_MCP_LEAN=0 for the whole server, gives the reply as it was.
 *
 * From an audit of 36 sessions: a face row was about 90 tokens (its frame 40%, its box 25%) and an edge row 44 (mid and
 * dir repeat start and end), with values like 1.1368683772161603e-15 and 10.000000000000007.
 */

/** A flat face's frame comes with this many rows or fewer, or with frames: true. */
export const FRAME_ROWS = 3;

type Row = Record<string, unknown>;

/** Every number at 1e-4 (a ten-thousandth of a mm or of a degree), without a negative zero. `turn` keeps its 1e-6. */
function rounded(value: unknown, key = ""): unknown {
  if (typeof value === "number") return Number.isFinite(value) && key !== "turn" ? Math.round(value * 1e4) / 1e4 + 0 : value;
  if (Array.isArray(value)) return value.map((item) => rounded(item, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Row).map(([name, item]) => [name, rounded(item, name)]));
  return value;
}

function leanFace(row: Row, input: Row, frames: boolean): Row {
  const { bbox, frame, ...rest } = row;
  return rounded({ ...rest, ...(input.bbox === true && bbox !== undefined ? { bbox } : {}), ...(frames && frame !== undefined ? { frame } : {}) }) as Row;
}

/** A straight edge is its start and end: its mid is halfway and its dir runs from one to the other. A curved one keeps mid. */
function leanEdge(row: Row): Row {
  if (row.dir === undefined) return rounded(row) as Row;
  const { mid: _mid, dir: _dir, ...rest } = row;
  return rounded(rest) as Row;
}

export function leanOff(input: Row): boolean {
  return input.full === true || process.env.LIME_MCP_LEAN === "0";
}

/** Past this many picked edges a probe or an applied blend counts them, and lists the first ECHO_EDGES_SHOWN once. */
export const ECHO_EDGES = 32;
export const ECHO_EDGES_SHOWN = 16;

/**
 * A blend's picked edges, said once. An edge selector's result came back three times: `edges`, the op as stored (each
 * edge a reference with its faces' signature) and the op as typed, on a refusal too; a fillet of every vertical edge
 * of a plate answered 4,036 tokens. Past ECHO_EDGES edges: `edges` is {count, first}, and stored and typed say "N edges".
 * edges_find with the same selector lists them all.
 */
function leanEcho(value: Row): Row {
  const long = (edges: unknown): edges is unknown[] => Array.isArray(edges) && edges.length > ECHO_EDGES;
  const counted = (op: unknown): unknown => (op && typeof op === "object" && long((op as Row).edges) ? { ...(op as Row), edges: `${((op as Row).edges as unknown[]).length} edges` } : op);
  const stored = counted(value.stored);
  const typed = counted(value.typed);
  if (!long(value.edges) && stored === value.stored && typed === value.typed) return value;
  return {
    ...value,
    ...(long(value.edges) ? { edges: { count: value.edges.length, first: value.edges.slice(0, ECHO_EDGES_SHOWN) } } : {}),
    ...(value.stored !== undefined ? { stored } : {}),
    ...(value.typed !== undefined ? { typed } : {}),
  };
}

const ECHO_TOOLS = new Set(["model_probe", "model_apply", "model_edit"]);

/** Past this many handles, the parts a run took back are counted, and the first ones named. */
export const TAKEN_BACK = 12;
export const TAKEN_BACK_SHOWN = 3;

/** A run taken back names every part it had made, and none of those handles leads anywhere any more. */
function leanRollback(value: Row): Row {
  const back = value.rolledBack;
  if (!back || typeof back !== "object") return value;
  return { ...value, rolledBack: Object.fromEntries(Object.entries(back as Row).map(([kind, handles]) => [kind, Array.isArray(handles) && handles.length > TAKEN_BACK ? { count: handles.length, first: handles.slice(0, TAKEN_BACK_SHOWN) } : handles])) };
}

/** Past this many steps, a build's rows are their sentences: which parts, onto what and from where is in the words. */
export const BUILD_ROWS = 40;

/**
 * `model_check {assembly}` names the parts of every step and every locked set, and a group on its way in is named whole
 * each time: 193 handles, several times over, for a machine of 349 parts. Past TAKEN_BACK, their number and the first ones; `detail: true` gives all of it.
 */
function leanBuild(value: Row): Row {
  const short = (rows: unknown) => (rows as Row[]).map((row) => (Array.isArray(row.parts) && row.parts.length > TAKEN_BACK ? { ...row, parts: { count: row.parts.length, first: row.parts.slice(0, TAKEN_BACK_SHOWN) } } : row));
  const steps = value.steps as Row[];
  return { ...value, steps: steps.length > BUILD_ROWS ? steps.map(({ says }) => says) : short(steps), ...(Array.isArray(value.locked) ? { locked: short(value.locked) } : {}) };
}

/** `value` as a chat reads it: the reply of `tool` called with `input`. A tool with no lean form is unchanged. */
export function leanReply(tool: string, input: Row, whole: Row): Row {
  if (leanOff(input)) return whole;
  const value = leanRollback(whole);
  if (ECHO_TOOLS.has(tool)) return leanEcho(value);
  if (value.ok !== true) return value;
  if (tool === "model_check" && input.assembly === true && input.detail !== true && Array.isArray(value.steps)) return leanBuild(value);
  if (tool === "model_describe" || tool === "faces_find" || tool === "edges_find") {
    const faces = Array.isArray(value.faces) ? (value.faces as Row[]) : null;
    const edges = Array.isArray(value.edges) ? (value.edges as Row[]) : null;
    const frames = input.frames === true || (faces !== null && faces.length <= FRAME_ROWS);
    return {
      ...value,
      ...(value.bounds !== undefined ? { bounds: rounded(value.bounds) } : {}),
      ...(typeof value.volumeMm3 === "number" ? { volumeMm3: rounded(value.volumeMm3) } : {}),
      ...(faces ? { faces: faces.map((row) => leanFace(row, input, frames)) } : {}),
      ...(edges ? { edges: edges.map(leanEdge) } : {}),
    };
  }
  return value;
}
