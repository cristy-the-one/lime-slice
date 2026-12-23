import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { orbitGlide } from "./orbit-glide.ts";
import { mountTurnPoint } from "./turn-point.ts";

let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

const WIDTH = 1200;
const HEIGHT = 800;

/** Just enough of a page: a canvas that takes events, and a mark that keeps its class and place. */
class FakeElement extends EventTarget {
  className = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  clientHeight = HEIGHT;
  children: FakeElement[] = [];
  readonly classList = {
    add: (name: string) => { if (!this.className.split(" ").includes(name)) this.className += ` ${name}`; },
    remove: (name: string) => { this.className = this.className.split(" ").filter((one) => one !== name).join(" "); },
    contains: (name: string) => this.className.split(" ").includes(name),
  };
  setAttribute() {}
  append(child: FakeElement) {
    child.parentElement = this;
    this.children.push(child);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: WIDTH, height: HEIGHT };
  }
}
const page = globalThis as unknown as { document: unknown; window: unknown };
page.document = { createElement: () => new FakeElement() };
page.window = globalThis;

type Turning = OrbitControls & { _rotateLeft(angle: number): void; _rotateUp(angle: number): void; _panLeft(distance: number, matrix: THREE.Matrix4): void };

function rig(clicks = false) {
  const camera = new THREE.PerspectiveCamera(40, WIDTH / HEIGHT, 0.1, 5000);
  camera.position.set(0, 100, 280);
  const controls = new OrbitControls(camera) as Turning;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  const host = new FakeElement();
  const canvas = new FakeElement();
  host.append(canvas);
  controls.domElement = canvas as unknown as HTMLElement;
  controls.update();
  const scene: { under: THREE.Vector3 | null } = { under: null };
  let looks = 0;
  const point = mountTurnPoint(controls, camera, canvas as unknown as HTMLElement, {
    pick: () => { looks += 1; return scene.under?.clone() ?? null; },
    clicks,
  });
  const step = orbitGlide(controls, camera);
  let now = 1000;
  const event = (type: string, init: Record<string, unknown> = {}) => {
    const ev = new Event(type);
    Object.assign(ev, { pointerId: 1, isPrimary: true, button: 0, clientX: 600, clientY: 400, ctrlKey: false, metaKey: false, shiftKey: false, ...init });
    canvas.dispatchEvent(ev);
  };
  return {
    camera, controls, canvas, scene, point, event,
    mark: host.children[1]!,
    looks: () => looks,
    /** Press, and begin to drag: what OrbitControls does with the pointer is `turn`. */
    grab(init: Record<string, unknown> = {}) {
      event("pointerdown", init);
      controls.dispatchEvent({ type: "start" });
      event("pointermove", { ...init, clientX: 620 });
    },
    drop() {
      event("pointerup", { clientX: 700 });
      controls.dispatchEvent({ type: "end" });
    },
    settle() { while (step((now += 16))) { /* damping */ } },
    screen(at: THREE.Vector3): [number, number] {
      camera.updateMatrixWorld();
      const p = at.clone().project(camera);
      return [((p.x + 1) / 2) * WIDTH, ((1 - p.y) / 2) * HEIGHT];
    },
  };
}
const gap = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// A part far from the middle of the view, on a plate the camera looks at the middle of.
const spot = new THREE.Vector3(70, 12, -40);

// As it was: the same turn about the middle of the view swings the part away.
const plain = rig();
const plainAt = plain.screen(spot);
plain.controls._rotateLeft(1.2);
plain.settle();
check("a turn about the middle swings an off-centre spot far", gap(plain.screen(spot), plainAt) > 200, gap(plain.screen(spot), plainAt).toFixed(1));

const a = rig();
a.scene.under = spot;
const placed = a.screen(spot);
a.grab();
check("the press alone does not move the picture", gap(a.screen(spot), placed) < 1e-3);
check("the target is at the spot's depth", Math.abs(a.controls.target.clone().sub(a.camera.position).dot(a.camera.getWorldDirection(new THREE.Vector3())) - spot.clone().sub(a.camera.position).dot(a.camera.getWorldDirection(new THREE.Vector3()))) < 1e-6);
const range = a.camera.position.distanceTo(spot);
a.controls._rotateLeft(1.2);
a.controls._rotateUp(-0.5);
let worst = 0;
for (let i = 0; i < 200; i++) {
  a.controls.update();
  worst = Math.max(worst, gap(a.screen(spot), placed));
}
check("the spot stays put through the whole turn and its damping", worst < 0.01, worst.toFixed(4));
check("the camera keeps its distance from it", Math.abs(a.camera.position.distanceTo(spot) - range) < 1e-6);
check("the camera did turn", a.controls.getAzimuthalAngle() < -1 || a.controls.getAzimuthalAngle() > 1, a.controls.getAzimuthalAngle().toFixed(3));
check("the mark is on while it turns, at the spot", a.mark.classList.contains("is-on") && a.mark.style.transform === `translate(${placed[0].toFixed(1)}px, ${placed[1].toFixed(1)}px)`, a.mark.style.transform);
check("one press looks once", a.looks() === 1, String(a.looks()));
a.drop();

// Beside the part, the last spot is still what it turns around.
a.scene.under = null;
const again = a.screen(spot);
a.grab({ clientX: 40, clientY: 40 });
a.controls._rotateLeft(-0.7);
a.settle();
check("a drag beside the part turns around the last spot", gap(a.screen(spot), again) < 0.05, gap(a.screen(spot), again).toFixed(4));
a.drop();

// Straight up and past it: the polar limit stops the turn, and the spot still holds.
a.scene.under = spot;
a.grab();
const top = a.screen(spot);
a.controls._rotateUp(9);
a.settle();
check("a turn that meets the polar limit keeps the spot", gap(a.screen(spot), top) < 0.05, gap(a.screen(spot), top).toFixed(4));
a.drop();

// A pan carries the spot off the view: then the view turns around its middle again.
const b = rig();
b.scene.under = spot;
b.grab();
b.drop();
b.scene.under = null;
b.controls._panLeft(-600, b.camera.matrix);
b.settle();
check("the pan took the spot off the view", Math.abs(b.screen(spot)[0] - WIDTH / 2) > WIDTH / 2, b.screen(spot).join());
b.grab();
check("a spot out of view is let go", b.point.spot() === null);
const middle = b.controls.target.clone();
b.controls._rotateLeft(0.8);
b.settle();
check("and the view turns around its middle", b.controls.target.distanceTo(middle) < 1e-6);
b.drop();

// A pan is not a turn: it keeps the chosen spot, and moves what is under the pointer with it.
const c = rig();
c.scene.under = spot;
c.grab();
c.drop();
c.scene.under = new THREE.Vector3(-30, 5, 60);
c.grab({ button: 2 });
check("a pan leaves the spot as chosen", !!c.point.spot() && c.point.spot()!.distanceTo(spot) < 1e-9);
c.drop();

// A click chooses the spot and leaves the camera's own numbers alone.
const d = rig(true);
d.scene.under = spot;
const eye = d.camera.position.clone();
const aim = d.controls.target.clone();
d.event("pointerdown");
d.controls.dispatchEvent({ type: "start" });
d.event("pointerup");
check("a click chooses the spot", !!d.point.spot() && d.point.spot()!.distanceTo(spot) < 1e-9);
check("a click moves neither the camera nor its target", d.camera.position.equals(eye) && d.controls.target.equals(aim));
check("a click shows the mark", d.mark.classList.contains("is-on"));
d.point.clear();
check("a new framing forgets the spot and the mark", d.point.spot() === null && !d.mark.classList.contains("is-on"));

// Where a click selects, it chooses no spot: the next turn beside the part stays about the middle of the view.
const g = rig();
g.scene.under = spot;
g.event("pointerdown");
g.controls.dispatchEvent({ type: "start" });
g.event("pointerup");
check("a click that selects chooses no spot, and looks for none", g.point.spot() === null && g.looks() === 0);

// A press a tool took (a pushed face, a brush) is not a turn: nothing moves, and a stroke does not choose.
const e = rig();
e.scene.under = spot;
e.event("pointerdown");
e.event("pointermove", { clientX: 700 });
e.event("pointerup", { clientX: 700 });
check("a drag another tool took does not choose a spot", e.point.spot() === null && e.looks() === 0);

// A preset sets the camera and its target, then updates: that is no turn, whatever spot was used last.
const f = rig();
f.scene.under = spot;
f.grab();
f.drop();
f.settle();
f.camera.position.set(300, 40, 10);
f.controls.target.set(5, 6, 7);
f.controls.update();
check("a view preset lands where it says", f.camera.position.distanceTo(new THREE.Vector3(300, 40, 10)) < 1e-6 && f.controls.target.distanceTo(new THREE.Vector3(5, 6, 7)) < 1e-6, f.camera.position.toArray().join());

if (failed > 0) {
  console.error(`${failed} turn-point check(s) failed`);
  process.exit(1);
}
console.log("turn-point ok");
