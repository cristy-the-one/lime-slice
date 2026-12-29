/** The chooser's rows: the plane, the offset field. */
import { S } from "./state";
import { paragraph, planeButton, textButton } from "./cards";
import { FACE_FOR_HOLES } from "./helpers";
import { publish } from "./view";
import { make } from "../../ui/dom.ts";

export function chooserRow(): Node[] {
  return [
    ...(S.faceForHoles ? [paragraph(FACE_FOR_HOLES)] : []),
    paragraph("Sketch on"),
    planes(),
    offsetField(),
    textButton("Cancel", { sketchCancel: "" }),
  ];
}

/** The planes are drawn in the view too, where a click on one, or on a flat face, does the same. */
function planes(): HTMLElement {
  return make("div", { className: "sketch-planes" }, planeButton("XY", "XY"), planeButton("XZ", "XZ"), planeButton("YZ", "YZ"), planeButton("workplane", "Workplane"));
}

function offsetField(): HTMLElement {
  const label = make("label", { className: "sketch-offset" }, "Offset ");
  const input = make("input", {
    type: "text", inputMode: "decimal", size: 5, value: String(S.chooseOffset), "data-sketch-offset": "", "aria-label": "Offset of the origin plane, mm",
    title: "Move XY, XZ or YZ along its normal before sketching on it.",
  });
  input.addEventListener("input", () => {
    const value = Number(input.value.trim().replace(",", "."));
    input.setAttribute("aria-invalid", Number.isFinite(value) ? "false" : "true");
    if (!Number.isFinite(value)) {
      S.host.readout("Type the offset in millimetres, such as 30 or -5.");
      return;
    }
    S.chooseOffset = value;
    publish("skip");
  });
  label.append(input, " mm");
  return label;
}

/** Keep a fixed label inside the window. A driving dimension must not slide fully off screen. */
export function placeFixed(node: HTMLElement, x: number, y: number) {
  const width = node.offsetWidth || 72;
  const height = node.offsetHeight || 22;
  const left = Math.min(window.innerWidth - 8 - width / 2, Math.max(8 + width / 2, x));
  const top = Math.min(window.innerHeight - 8 - height / 2, Math.max(8 + height / 2, y));
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
}
