/**
 * The Model workspace's markup, written when its module first loads (the Model tab, a Model command, a project with
 * Model steps, or the idle prefetch). Ids are the same as when it sat in app/markup.ts. Each part goes where it sat
 * there: the rail set before the slicer flyouts, the dock beside Settings, the view in the stage's empty Model frame,
 * Inspect beside Results, the export sheet after the unsaved-changes sheet.
 */
import { SCREWS } from "../../model-hole";
import { SPLIT_TILT_MAX_DEG } from "../../model-plane";
import { PRIMITIVES } from "../../model-primitive";
import { HEAT_ROWS, PART_GROUPS, PART_NOMINALS, V_SECTIONS } from "../../model-part";
import { BEARING_DESIGNATIONS } from "../../model-bearing";
import { DEFAULT_TEXT_FONT, PEN_FONTS, TEXT_FONTS } from "../../modeling/text-fonts";

const RAIL = `
      <!-- E3. The Model tools: chrome.ts moves this set into the rail. A group folds into one flyout button when the window is too short for it. -->
      <div class="rail-set rail-model" id="railModel" data-for="model" role="group" aria-label="Model tools" data-model-ui>
        <div class="rail-group" data-group="create" role="group" aria-label="Create">
          <span class="rail-caption" aria-hidden="true" title="Create">Make</span>
          <div class="rail-tools">
            <button class="model-tool" id="modelToolNew" type="button" data-tool="create" aria-pressed="false" data-tip="New solid: a box, cylinder, cone, or another primitive" data-cap="New solid">New solid</button>
            <!-- --- S2 sketch --- no data-tool: Sketch is a mode, not a dock handle. S. -->
            <button class="model-tool" id="modelToolSketch" type="button" aria-pressed="false" data-tip="Sketch on a face, an origin plane, or the workplane. The drawing tools are in the sketch card." data-cap="Sketch">Sketch</button>
            <button class="model-tool" id="modelToolPatch" type="button" data-tool="patch" hidden aria-pressed="false" data-tip="Patch: fill an opening. Each edge shows G0, G1, or G2." data-cap="Patch">Patch</button>
            <button class="model-tool" id="modelToolNurbs" type="button" data-tool="sculpt" hidden aria-pressed="false" data-tip="NURBS: drag poles on a surface. On a solid it stays in the Features menu." data-cap="NURBS">NURBS</button>
            <button class="model-tool" id="modelToolBlend" type="button" data-tool="blend" hidden aria-pressed="false" data-tip="Blend: bridge two open edges. G1 or G2, with a tension on each side." data-cap="Blend">Blend</button>
          </div>
        </div>
        <div class="rail-group" data-group="shape" data-solid-only role="group" aria-label="Shape">
          <div class="rail-sep"></div>
          <span class="rail-caption" aria-hidden="true" title="Shape">Shape</span>
          <div class="rail-tools">
            <!-- P1: Push/Pull. P. Also the gesture when no other model tool is open. -->
            <button class="model-tool" id="modelToolPull" type="button" data-tool="pushpull" aria-pressed="false" data-tip="Push/Pull: move a face. Hold Alt to add or cut material on that face only" data-cap="Push/Pull">Push/Pull</button>
            <button class="model-tool" id="modelToolFillet" type="button" data-tool="fillet" aria-pressed="false" data-tip="Fillet: round every selected edge in one step" data-cap="Fillet">Fillet</button>
            <button class="model-tool" id="modelToolChamfer" type="button" data-tool="chamfer" aria-pressed="false" data-tip="Chamfer: bevel every selected edge in one step" data-cap="Chamfer">Chamfer</button>
            <!-- A2 shell -->
            <button class="model-tool" id="modelToolShell" type="button" data-tool="shell" aria-pressed="false" data-tip="Shell: hollow the solid to a wall thickness, with picked faces open" data-cap="Shell">Shell</button>
            <button class="model-tool" id="modelToolDraft" type="button" data-tool="draft" hidden aria-pressed="false" data-tip="Draft: tilt the picked walls. A positive angle opens them toward the pull so the part releases" data-cap="Draft">Draft</button>
            <button class="model-tool" id="modelToolSplit" type="button" data-tool="split" aria-pressed="false" data-tip="Split along X, Y, Z, or a picked flat face, and tilt the plane" data-cap="Split">Split</button>
            <button class="model-tool" id="modelToolScale" type="button" data-tool="scale" aria-pressed="false" data-tip="Scale solid" data-cap="Scale">Scale</button>
          </div>
        </div>
        <div class="rail-group" data-group="features" data-solid-only role="group" aria-label="Features">
          <div class="rail-sep"></div>
          <span class="rail-caption" aria-hidden="true" title="Features">Feat.</span>
          <div class="rail-tools">
            <button class="model-tool" id="modelToolBoolean" type="button" data-tool="boolean" aria-pressed="false" data-tip="Boolean: fuse, cut, or intersect a primitive or another object on the plate" data-cap="Boolean">Boolean</button>
            <button class="model-tool" id="modelToolPattern" type="button" data-tool="pattern" aria-pressed="false" data-tip="Pattern: repeat history steps in a line, around an axis, or along a path" data-cap="Pattern">Pattern</button>
            <button class="model-tool" id="modelToolMirror" type="button" data-tool="mirror" aria-pressed="false" data-tip="Mirror: mirror history steps across X, Y, Z, or a picked flat face" data-cap="Mirror">Mirror</button>
            <button class="model-tool" id="modelToolHole" type="button" data-tool="hole" aria-pressed="false" data-tip="Hole: cut a cylinder into the picked face, or straight down" data-cap="Hole">Hole</button>
            <!-- A3 composite features: one button, the last used on it, the rest in the menu beside the rail. -->
            <div class="model-feature" id="modelFeature">
              <button class="model-tool" id="modelToolFeatures" type="button" data-tool="pocket" aria-pressed="false" data-tip="Cut a rect, circle, or arch into the picked face" data-cap="Pocket">Pocket</button>
              <button class="model-feature-more" id="modelFeatureMore" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="modelFeatureMenu" aria-label="Features" data-tip="Pocket, boss, texture, array, ribs, text, patch, blend, NURBS, parameters, plugins, stress, split to print, print transition"></button>
              <div class="model-feature-menu" id="modelFeatureMenu" role="menu" aria-label="Features" hidden>
                <button class="model-tool" type="button" role="menuitem" data-tool="pocket">Pocket</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="boss">Boss</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="texture">Texture</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="array">Array</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="ribs">Ribs</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="text">Text</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="patch">Patch</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="blend">Blend</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="sculpt">NURBS</button>
                <!-- --- A6. Parameters live in the Model dock; this goes to them. --- -->
                <button id="modelMenuParameters" type="button" role="menuitem" data-tip="Open Parameters. Ctrl+Alt+P also opens them when the dock is closed.">Parameters</button>
                <!-- --- Plugins (docs/plan-recipe-plugins.md D13): the library's card, beside Parameters. No rail button. --- -->
                <button id="modelMenuPlugins" type="button" role="menuitem" data-tip="Run a plugin from your library on this part or as a new one. Ctrl+Alt+L">Plugins…</button>
                <!-- --- Auto ribs (docs/plan-auto-ribs.md 7.1): a card like Print transition's, next to Stress. --- -->
                <button id="modelMenuAutoRibs" type="button" role="menuitem" data-tip="Click a wall, Run, Apply: ribs where the wall bends, and no more than it needs. One History step.">Auto ribs…</button>
                <button id="modelMenuStress" type="button" role="menuitem" data-tip="Hold, load, and solve for stress. The solid is not edited.">Stress…</button>
                <!-- --- Split to print (D10): a card of its own, not a rail tool. The rail's Split stays one plane. --- -->
                <button id="modelMenuSplitPrint" type="button" role="menuitem" data-tip="Cut a part too large for the printer into pieces that fit, each an object on the plate.">Split to print…</button>
                <!-- --- Print transitions (docs/plan-belt-transitions.md, step 3): a card like Split to print's, no rail button. --- -->
                <button id="modelMenuTransition" type="button" role="menuitem" data-tip="Add a flat wedge in a concave corner, or a gusset under a lip, so each row of it stands on the row before on this printer.">Print transition…</button>
              </div>
            </div>
          </div>
        </div>
        <div class="rail-group" data-group="inspect" role="group" aria-label="Inspect">
          <div class="rail-sep"></div>
          <span class="rail-caption" aria-hidden="true" title="Inspect">Check</span>
          <div class="rail-tools">
            <!-- A mesh has no solid; Measure still reads the face under the pointer, so it is not solid-only. -->
            <button class="model-tool" id="modelToolMeasure" type="button" data-tool="measure" aria-pressed="false" data-tip="Measure: drag two points and read the distance and the face under the pointer" data-cap="Measure">Measure</button>
            <!-- --- A7 model check --- also for a mesh, so not solid-only. -->
            <button class="model-tool" id="modelToolCheck" type="button" data-tool="check" data-command="model-check" aria-pressed="false" data-tip="Check: overhangs, ceilings, islands, thin walls, and whether it fits the build volume" data-cap="Check">Check</button>
            <!-- --- A10. View: section, colour by step, the bed, the sizes. --- -->
            <button class="model-look-open" id="modelLookOpen" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="modelLookPanel" data-tip="View: section, colour by step, the bed" data-cap="View">View</button>
          </div>
        </div>
        <div class="rail-group" data-group="frame" data-solid-only role="group" aria-label="Frame">
          <div class="rail-sep"></div>
          <span class="rail-caption" aria-hidden="true" title="Frame">Frame</span>
          <div class="rail-tools">
            <button class="model-tool" id="modelToolWorkplane" type="button" data-tool="workplane" aria-pressed="false" data-tip="Workplane: the U, V, W frame Hole, Boolean, and Split are typed in. Move in design space is Pose's Move." data-cap="W.plane">Workplane</button>
            <!-- --- docs/plan-kicad-parts.md D7. Set origin: a Model step that moves the part's own frame. Workplane only sets where numbers are typed. --- -->
            <button class="model-tool" id="modelToolOrigin" type="button" data-tool="origin" data-command="model-set-origin" aria-pressed="false" data-tip="Set origin: move and turn this part's own frame, the one a part export is written in. The solid moves; its shape does not. Workplane sets where you type numbers; Set origin moves the solid." data-cap="Origin">Set origin</button>
          </div>
        </div>
        <!-- The phone's History sheet. The desktop shows History in the Model dock. -->
        <button class="model-tool" id="modelHistoryOpen" type="button" data-solid-only aria-controls="modelHistory" aria-expanded="false" data-tip="History" data-cap="History">History</button>
      </div>
      <!-- The rail foot's Model buttons: chrome.ts moves them above the dock toggle. -->
      <div class="rail-set rail-model-foot" id="railModelFoot" data-for="model" role="group" aria-label="Model history and export" data-model-ui>
        <div class="rail-group" data-group="edit" role="group" aria-label="Edit">
          <span class="rail-caption" aria-hidden="true" title="Edit">Edit</span>
        </div>
        <button class="model-tool" id="modelUndo" type="button" data-solid-only disabled data-tip="Undo the last solid edit" data-cap="Undo">Undo</button>
        <button class="model-tool" id="modelRedo" type="button" data-solid-only disabled data-tip="Redo the last solid edit" data-cap="Redo">Redo</button>
        <button class="model-tool" id="modelStep" type="button" data-solid-only data-tip="Export this solid as a STEP file" data-cap="STEP">STEP</button>
        <div class="rail-sep"></div>
      </div>
      <div class="rail-fly model-look-panel" id="modelLookPanel" role="dialog" aria-label="View" data-model-ui hidden>
        <h3>View</h3>
        <button class="btn model-look-toggle" id="modelResetView" type="button" data-tip="Reset view. Shift: every object">Reset view</button>
        <label class="model-keep"><input id="modelSection" type="checkbox"> Section</label>
        <div class="model-look-axis" id="modelSectionAxis" role="group" aria-label="Section plane">
          <button type="button" data-axis="x" aria-pressed="false">X</button>
          <button type="button" data-axis="y" aria-pressed="false">Y</button>
          <button type="button" data-axis="z" aria-pressed="true">Z</button>
          <button type="button" data-axis="face" aria-pressed="false">Face</button>
        </div>
        <label class="model-look-offset">Offset <input id="modelSectionOffset" type="number" step="0.1" value="0" aria-label="Section offset"></label>
        <label class="model-keep"><input id="modelSectionFlip" type="checkbox"> Flip</label>
        <label class="model-keep"><input id="modelColourSteps" type="checkbox"> Colour by step</label>
        <!-- --- Organic surfaces S1 (U1–U2): Shading analysis modes & UV surface grid. --- -->
        <span class="model-look-label">Shading</span>
        <div class="model-look-axis" id="modelShading" role="group" aria-label="Surface shading">
          <button type="button" data-shading="normal" aria-pressed="true" data-tip="Standard solid shading">Normal</button>
          <button type="button" data-shading="step" aria-pressed="false" data-tip="Colour each face by the step that made it">Step</button>
          <button type="button" data-shading="zebra" aria-pressed="false" data-tip="Zebra reflection stripes to inspect G0 / G1 / G2 smoothness (Alt+Z)">Zebra</button>
          <button type="button" data-shading="curvature" aria-pressed="false" data-tip="Bend tightness &amp; curvature heatmap (Alt+C)">Curv</button>
        </div>
        <div class="model-look-sub" id="modelZebraRow" hidden>
          <label class="model-look-offset">Stripes <input id="modelZebraStripes" class="model-look-range" type="range" min="4" max="32" step="2" value="12" aria-label="Zebra stripe count"></label>
          <div class="model-look-axis" id="modelZebraAxis" role="group" aria-label="Zebra band direction">
            <button type="button" data-zebra-axis="view" aria-pressed="true">View</button>
            <button type="button" data-zebra-axis="horizontal" aria-pressed="false">Horiz</button>
            <button type="button" data-zebra-axis="vertical" aria-pressed="false">Vert</button>
          </div>
        </div>
        <div class="model-look-sub" id="modelCurvatureRow" hidden>
          <div class="model-look-axis" id="modelCurvatureMode" role="group" aria-label="Curvature readout">
            <button type="button" data-curvature-mode="radius" aria-pressed="true" data-tip="Tightest bend radius in mm — red highlights bends tighter than the threshold">Radius</button>
            <button type="button" data-curvature-mode="gaussian" aria-pressed="false" data-tip="Gaussian curvature K: dome (warm), flat/cylinder (neutral), saddle (blue)">Gauss</button>
            <button type="button" data-curvature-mode="mean" aria-pressed="false" data-tip="Mean curvature H: convex ridge (warm) vs concave valley (blue)">Mean</button>
          </div>
          <label class="model-look-offset" id="modelCurvatureWarnRow">Warn &lt; <input id="modelCurvatureWarn" type="number" min="0.1" max="100" step="0.2" value="2" aria-label="Bend radius warning threshold, millimetres"> mm</label>
        </div>
        <label class="model-keep" data-tip="Show real UV isoparametric grid lines on curved faces (Alt+I)"><input id="modelIsoparms" type="checkbox"> Surface grid (Isoparms)</label>
        <p class="model-note" id="modelSectionNote" hidden></p>
        <!-- --- Split to print, Explode (D12): a view of the pieces, never saved. Shown when the part has pieces. --- -->
        <div class="model-explode" id="modelExplodeRow" hidden>
          <label class="model-keep" data-tip="Spread the split to print's pieces apart along each cut, with their numbers. Saves nothing"><input id="modelExplode" type="checkbox"> Explode</label>
          <label class="model-look-offset">Gap <input id="modelExplodeGap" type="number" min="0" max="500" step="1" value="10" aria-label="Explode gap, millimetres"></label>
        </div>
        <hr />
        <button class="btn model-look-toggle" id="modelBedToggle" type="button" aria-pressed="true" data-tip="Show the bed and build volume for size">Bed and build volume</button>
        <label class="model-keep"><input id="modelRulers" type="checkbox"> Sizes and scale bar</label>
      </div>
`;

const DOCK = `
        <!-- E3. Model's side of the dock: the open tool on top with Cancel and Apply pinned, the sketch card, History, Parameters. -->
        <div class="model-dock" id="modelDock" data-model-ui>
          <section class="model-panel" id="modelPanel" aria-labelledby="modelPanelTitle" hidden>
            <div class="model-panel-head">
              <h3 class="model-panel-title" id="modelPanelTitle"></h3>
              <h3 class="model-edit-head" id="modelEditHead" hidden></h3>
              <kbd class="model-panel-key" aria-hidden="true">Esc</kbd>
            </div>
            <div class="model-panel-body" id="modelPanelBody">
              <!-- Assemblies M11: which frame this member's Model numbers are in, as model_place {frame} sets it. -->
              <div class="modes model-plane-modes" id="modelPlaceFrame" data-for="place" data-member role="group" aria-label="Numbers in" hidden>
                <button class="btn mode" type="button" data-place-frame="part" aria-pressed="false" data-tip="Numbers in this part's own frame, as its drawing gives them. Model draws the part as it was modelled.">Part frame</button>
                <button class="btn mode" type="button" data-place-frame="model" aria-pressed="false" data-tip="Numbers in model space, where the assembly puts the part.">Model frame</button>
              </div>
              <div class="modes model-plane-modes" id="modelWpModes" data-for="workplane" role="group" aria-label="Workplane">
                <button class="btn mode on" id="modelWpGlobal" type="button" data-wp="global" aria-pressed="true" data-tip="Model space: U is X, V is Y, W is Z">Global</button>
                <button class="btn mode" id="modelWpBed" type="button" data-wp="bed" aria-pressed="false" data-tip="Under the middle of the part, W up">Bed</button>
                <button class="btn mode" id="modelWpFace" type="button" data-wp="face" aria-pressed="false" data-tip="On a picked flat face, W out of it">Face</button>
              </div>
              <!-- --- docs/plan-kicad-parts.md D9. A named plane through the frame's origin, as plane and flip name it over MCP. --- -->
              <div class="modes model-plane-modes" id="modelWpPlanes" data-for="workplane" role="group" aria-label="Named plane">
                <button class="btn mode" type="button" data-wp-plane="XY" aria-pressed="false" data-tip="XY: U is +X, V is +Y, W is +Z">XY</button>
                <button class="btn mode" type="button" data-wp-plane="XZ" aria-pressed="false" data-tip="XZ: U is +X, V is +Z, W is −Y">XZ</button>
                <button class="btn mode" type="button" data-wp-plane="YZ" aria-pressed="false" data-tip="YZ: U is +Y, V is +Z, W is +X">YZ</button>
                <button class="btn mode" id="modelWpFlip" type="button" aria-pressed="false" data-tip="Flip: the plane turns half round V, so U and W reverse and V stays up">Flip</button>
              </div>
              <!-- A5: edges a step made. Picked is today's fillet; A step takes every edge that history row made. -->
              <div class="modes" id="modelEdgeModes" data-for="fillet chamfer" role="group" aria-label="Edges">
                <button class="btn mode on" id="modelEdgesPicked" type="button" data-edge-mode="picked" aria-pressed="true">Picked</button>
                <button class="btn mode" id="modelEdgesStep" type="button" data-edge-mode="step" aria-pressed="false" data-tip="Every sharp edge a history step made that is still on this solid">A step</button>
              </div>
              <button class="btn" type="button" id="modelEdgesParallel" data-for="fillet chamfer" data-when="picked" data-tip="Add straight edges parallel to the last pick and of equal length, including inner and hidden edges. Ctrl+Z reverses the expansion before another pick. Shift-click removes one edge.">Add matching parallels</button>
              <!-- S3 (U5): Fillet profile: circular arc (G1, default), curvature-continuous (G2), or conic rho. -->
              <div class="modes" id="modelBlendContinuity" data-for="blend" role="group" aria-label="Blend continuity">
                <button class="btn mode on" type="button" data-blend-continuity="g1" aria-pressed="true" data-tip="The blend leaves each edge with the same tangent as the sheet.">G1</button>
                <button class="btn mode" type="button" data-blend-continuity="g2" aria-pressed="false" data-tip="The blend also matches curvature across each edge.">G2</button>
              </div>
              <div class="modes" id="modelFilletProfile" data-for="fillet" role="group" aria-label="Fillet profile">
                <button class="btn mode on" type="button" data-fillet-profile="g1" aria-pressed="true" data-tip="Circular arc cross-section (G1, default)">Circular G1</button>
                <button class="btn mode" type="button" data-fillet-profile="g2" aria-pressed="false" data-tip="Curvature-continuous blend (G2), exact on a straight edge between two flat faces">Smooth G2</button>
                <button class="btn mode" type="button" data-fillet-profile="conic" aria-pressed="false" data-tip="Conic profile with fullness ρ, on a straight edge between two flat faces">Conic</button>
              </div>
              <!-- Organic surfaces: G2 and conic are built exactly only on a straight edge between two flat faces; the kernel refuses edges that meet at a corner, and says why. -->
              <p class="model-note" id="modelFilletProfileNote" data-for="fillet" data-fillet-profile="g2 conic" data-tip="Built exactly only on a straight edge between two flat faces. Picked edges that meet at a corner are refused, with the reason.">Only on straight edges between flat faces.</p>
              <!-- Gaps 13: equal sides, two sizes, or a size and an angle. -->
              <div class="modes" id="modelChamferForm" data-for="chamfer" role="group" aria-label="Chamfer sides">
                <button class="btn mode on" type="button" data-chamfer-form="equal" aria-pressed="true" data-tip="Size along both faces">Equal</button>
                <button class="btn mode" type="button" data-chamfer-form="two" aria-pressed="false" data-tip="Size along the upper face, Other side along the other">Two sizes</button>
                <button class="btn mode" type="button" data-chamfer-form="angle" aria-pressed="false" data-tip="Size along the upper face, at an angle from it">Angle</button>
              </div>
              <div class="modes model-plane-modes" id="modelPlaneModes" data-for="split" role="group" aria-label="Plane">
                <button class="btn mode" id="modelSplitX" type="button" data-plane="x" aria-pressed="false" data-tip="Cut square to X">X</button>
                <button class="btn mode" id="modelSplitY" type="button" data-plane="y" aria-pressed="false" data-tip="Cut square to Y">Y</button>
                <button class="btn mode on" id="modelSplitZ" type="button" data-plane="z" aria-pressed="true" data-tip="Cut square to Z">Z</button>
                <button class="btn mode" id="modelSplitFace" type="button" data-plane="face" aria-pressed="false" data-tip="Cut parallel to a picked flat face">Face</button>
              </div>
              <div class="model-prims" id="modelPrim" data-for="boolean create" role="radiogroup" aria-label="Primitive">${PRIMITIVES.map(
                (entry, i) => `<button class="model-prim" type="button" role="radio" data-kind="${entry.kind}" aria-label="${entry.label}" data-tip="${entry.label}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${entry.label}</button>`,
              ).join("")}<button class="model-prim" id="modelWithObject" type="button" role="radio" data-kind="object" data-for="boolean" aria-label="Another object" data-tip="Another object on the plate: a split piece, an import, or a new solid" aria-checked="false" tabindex="-1">Object</button></div>
              <div class="model-objects" id="modelObjects" data-for="boolean" data-with="object" role="radiogroup" aria-label="Tool object"></div>
              <div class="model-fields">
                <label data-for="boolean create" data-with="primitive" data-prim="box wedge ellipsoid" data-snap="1"><span class="scrub-label" data-scrub>Width X</span><input id="modelDx" type="number" step="0.1" value="10" aria-label="Width X"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="box wedge ellipsoid" data-snap="1"><span class="scrub-label" data-scrub>Depth Y</span><input id="modelDy" type="number" step="0.1" value="10" aria-label="Depth Y"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="box wedge ellipsoid" data-snap="1"><span class="scrub-label" data-scrub>Height Z</span><input id="modelDz" type="number" step="0.1" value="10" aria-label="Height Z"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="wedge" data-snap="1"><span class="scrub-label" data-scrub>Top X</span><input id="modelTopX" type="number" step="0.1" min="0" value="3" aria-label="Top face length along x"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="cylinder sphere cone torus tube" data-snap="1"><span class="scrub-label" id="modelRadiusLabel" data-scrub>Radius</span><input id="modelRadius" type="number" step="0.1" min="0" value="5" aria-label="Radius"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="cone" data-snap="1"><span class="scrub-label" data-scrub>Top radius</span><input id="modelTopR" type="number" step="0.1" min="0" value="2" aria-label="Top radius"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="torus" data-snap="1"><span class="scrub-label" data-scrub>Tube radius</span><input id="modelTube" type="number" step="0.1" min="0" value="1.5" aria-label="Tube radius"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="tube" data-snap="1"><span class="scrub-label" data-scrub>Inner radius</span><input id="modelInnerR" type="number" step="0.1" min="0" value="3" aria-label="Inner radius"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="polygon" data-snap="1"><span class="scrub-label" data-scrub>Sides</span><input id="modelSides" type="number" step="1" min="3" max="64" value="6" data-whole aria-label="Sides"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="polygon" data-snap="1"><span class="scrub-label" id="modelAcrossLabel" data-scrub>Across flats</span><input id="modelAcross" type="number" step="0.1" min="0" value="10" aria-label="Width across flats"></label>
                <!-- Gear: teeth, module and thickness first; the bore and the hub next; the tooth form under More. -->
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-snap="1" data-tip="6 to 150."><span class="scrub-label" data-scrub>Teeth</span><input id="modelGearTeeth" type="number" step="1" min="6" max="150" value="20" data-whole aria-label="Teeth, 6 to 150"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-snap="0.25" data-tip="Tooth size: the pitch diameter over the teeth."><span class="scrub-label" data-scrub>Module</span><input id="modelGearModule" type="number" step="0.05" min="0.05" max="50" value="1.5" aria-label="Module, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-tip="External: teeth out. Ring: teeth in, an internal gear a pinion turns inside, the same way round. Rack: straight, along X, teeth up Y; a pinion moves it pi m z / 360 mm a degree."><span>Gear</span><select id="modelGearKind" aria-label="Gear kind"><option value="external">External</option><option value="ring">Ring (internal)</option><option value="rack">Rack</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-kind="rack" data-snap="1" data-tip="The rack's bar under its roots. 0 for 1.5 modules."><span class="scrub-label" data-scrub>Back</span><input id="modelGearBack" type="number" step="0.1" min="0" value="0" aria-label="Rack back under the roots, mm; 0 for 1.5 modules"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-kind="ring" data-snap="1" data-tip="The ring's outside diameter. 0 for two modules outside its roots."><span class="scrub-label" data-scrub>Rim ⌀</span><input id="modelGearRim" type="number" step="0.1" min="0" value="0" aria-label="Ring rim diameter, mm; 0 for two modules outside its roots"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="cylinder cone polygon tube gear" data-snap="1"><span class="scrub-label" id="modelHeightLabel" data-scrub>Height</span><input id="modelHeight" type="number" step="0.1" min="0" value="10" aria-label="Height"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-kind="external" data-snap="1" data-tip="0 for none."><span class="scrub-label" data-scrub>Bore</span><input id="modelGearBore" type="number" step="0.1" min="0" value="0" aria-label="Bore, mm; 0 for none"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-kind="external" data-tip="Round, hex (sized across flats), or D."><span>Bore shape</span><select id="modelGearBoreShape" aria-label="Bore shape"><option value="round">Round</option><option value="hex">Hex</option><option value="d">D</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-bore="d" data-snap="0.5" data-tip="From the flat to the far side. 0 for 0.9 × the bore."><span class="scrub-label" data-scrub>Flat</span><input id="modelGearBoreFlat" type="number" step="0.1" min="0" value="0" aria-label="D bore, flat to far side, mm; 0 for 0.9 times the bore"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-kind="external" data-snap="1" data-tip="0 for none."><span class="scrub-label" data-scrub>Hub ⌀</span><input id="modelGearHub" type="number" step="0.1" min="0" value="0" aria-label="Hub diameter, mm; 0 for none"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="gear" data-gear-kind="external" data-snap="1" data-tip="Above the gear. 0 for none."><span class="scrub-label" data-scrub>Hub height</span><input id="modelGearHubH" type="number" step="0.1" min="0" value="0" aria-label="Hub height above the gear, mm; 0 for none"></label>
                <details class="stress-more model-gear-more" id="modelGearMore" data-for="boolean create" data-with="primitive" data-prim="gear">
                  <summary>More</summary>
                  <div class="model-fields">
                    <label data-snap="5" data-tip="10 to 30. Gears that mesh share it."><span class="scrub-label" data-scrub>Pressure°</span><input id="modelGearPressure" type="number" step="0.5" min="10" max="30" value="20" aria-label="Pressure angle, degrees"></label>
                    <label data-snap="0.05" data-tip="Play at the pitch circle, 0 to one module."><span class="scrub-label" data-scrub>Backlash</span><input id="modelGearBacklash" type="number" step="0.01" min="0" value="0.1" aria-label="Backlash, mm"></label>
                    <label data-gear-kind="external" data-snap="0.1" data-tip="Profile shift, times the module: -1 to 1."><span class="scrub-label" data-scrub>Shift</span><input id="modelGearShift" type="number" step="0.05" min="-1" max="1" value="0" aria-label="Profile shift, times the module"></label>
                    <label data-gear-kind="external ring" data-snap="15" data-tip="Turns the teeth about the axis."><span class="scrub-label" data-scrub>Phase°</span><input id="modelGearPhase" type="number" step="1" value="0" aria-label="Phase, degrees"></label>
                  </div>
                </details>
                <!-- Parts (docs/plan-mech-parts.md): one Part button, Fasteners, Fittings, Brackets and Pulleys. The table row on the card, overrides under More. -->
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-wide><span>Kind</span><select id="modelPartKind" aria-label="Part kind">${PART_GROUPS.map((group) => `<optgroup label="${group.label}">${group.kinds.map((entry) => `<option value="${entry.id}">${entry.label}</option>`).join("")}</optgroup>`).join("")}</select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="plate bracket"><span>Hole for</span><select id="modelPartHoleFor" aria-label="Hole for">${PART_NOMINALS.map((nominal) => `<option value="${nominal}"${nominal === "M4" ? " selected" : ""}>${nominal}</option>`).join("")}<option value="free">Free</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="plate bracket" data-snap="1"><span class="scrub-label" id="modelPartWidthLabel" data-scrub>Width</span><input id="modelPartWidth" type="number" step="0.1" min="0" value="80" aria-label="Width, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="plate bracket" data-snap="1"><span class="scrub-label" id="modelPartDepthLabel" data-scrub>Depth</span><input id="modelPartDepth" type="number" step="0.1" min="0" value="60" aria-label="Depth, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="plate bracket" data-snap="0.5"><span class="scrub-label" id="modelPartGaugeLabel" data-scrub>Thickness</span><input id="modelPartGauge" type="number" step="0.1" min="0" value="4" aria-label="Thickness, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="plate bracket" data-snap="1"><span class="scrub-label" id="modelPartHolesLabel" data-scrub>Holes</span><input id="modelPartHoles" type="number" step="1" min="0" value="4" data-whole aria-label="Hole count"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="plate" data-snap="1" data-tip="0 lays the holes on a rectangle inset from the edges."><span class="scrub-label" data-scrub>Pitch circle</span><input id="modelPartPitch" type="number" step="0.1" min="0" max="200" value="0" aria-label="Pitch circle, mm; 0 for the inset rectangle"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="nut socket hex washer"><span>Nominal</span><select id="modelPartNominal" aria-label="Nominal size">${PART_NOMINALS.map((nominal) => `<option value="${nominal}"${nominal === "M6" ? " selected" : ""}>${nominal}</option>`).join("")}</select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="heat-set"><span>Article</span><select id="modelPartArticle" aria-label="Heat-set article">${HEAT_ROWS.map((row) => `<option value="${row.article}"${row.article === "RX-M3x5,7" ? " selected" : ""}>${row.article}</option>`).join("")}</select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="shaft"><span>Fit</span><select id="modelShaftFit" aria-label="Shaft fit"><option value="running">Running</option><option value="sliding" selected>Sliding</option><option value="press">Press</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="v"><span>Section</span><select id="modelPartSection" aria-label="V-belt section">${V_SECTIONS.map((section) => `<option value="${section}"${section === "SPZ" ? " selected" : ""}>${section}</option>`).join("")}</select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing"><span>Type</span><select id="modelPartBearingType" aria-label="Bearing type"><option value="ball">Ball</option><option value="roller">Cylindrical roller</option><option value="needle">Needle</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing"><span>Size</span><select id="modelPartBearingSize" aria-label="Bearing size">${BEARING_DESIGNATIONS.map((name) => `<option value="${name}"${name === "608" ? " selected" : ""}>${name}</option>`).join("")}<option value="custom">Custom</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing" data-bearing-kind="roller needle"><span>Form</span><select id="modelPartBearingForm" aria-label="Bearing form"><option value="nu">NU</option></select></label>
                <p class="model-part-row" id="modelPartRow" data-for="boolean create" data-with="primitive" data-prim="part"></p>
                <p class="model-bearing-axial" id="modelPartBearingAxial" data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing" data-bearing-kind="roller needle"></p>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="gt2" data-snap="1" data-tip="12 to 60, a whole number."><span class="scrub-label" data-scrub>Teeth</span><input id="modelPartTeeth" type="number" step="1" min="12" max="60" value="20" data-whole aria-label="Teeth, 12 to 60"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="v" data-snap="1" data-tip="1 to 6, a whole number."><span class="scrub-label" data-scrub>Grooves</span><input id="modelPartGrooves" type="number" step="1" min="1" max="6" value="1" data-whole aria-label="Grooves, 1 to 6"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring" data-snap="0.1" data-tip="Wire diameter, mm."><span class="scrub-label" data-scrub>Wire ⌀</span><input id="modelPartWire" type="number" step="0.1" min="0.1" value="1" aria-label="Wire diameter, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spacer shaft collar heat-set v spring bearing" data-snap="0.5"><span class="scrub-label" id="modelPartDiameterLabel" data-scrub>Outside ⌀</span><input id="modelPartDiameter" type="number" step="0.1" min="0" value="10" aria-label="Outside diameter, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring" data-snap="0.5" data-tip="Total coils (fractional allowed, up to 100)."><span class="scrub-label" data-scrub>Coils</span><input id="modelPartCoils" type="number" step="0.5" min="1" max="100" value="6" aria-label="Total coils"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring"><span>Ends</span><select id="modelPartEnds" aria-label="Spring ends"><option value="open">Open</option><option value="closed">Closed</option><option value="closed-ground" selected>Closed, ground</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring"><span>Hand</span><select id="modelPartHand" aria-label="Spring hand"><option value="right" selected>Right</option><option value="left">Left</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring" data-snap="0.5" data-tip="Unloaded length, mm."><span class="scrub-label" data-scrub>Free length</span><input id="modelPartFreeLength" type="number" step="any" min="0" value="15.33" aria-label="Free length, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring"><span>Print length</span><select id="modelPartPrintMode" aria-label="Print length mode"><option value="free" selected>Free</option><option value="typed">Typed</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring" data-spring-print="typed" data-snap="0.5" data-tip="The length the spring is printed at when Print length is Typed, mm."><span class="scrub-label" data-scrub>Typed length</span><input id="modelPartPrintLength" type="number" step="any" min="0" value="15.33" aria-label="Typed print length, mm"></label>
                <button type="button" id="modelPartUseCurrentLength" class="model-part-current-btn is-disabled" data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spring" aria-disabled="true" data-tip="Seat this spring in Pose to copy its current length.">Use current length</button>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spacer collar plate bracket gt2 v bearing" data-snap="0.5"><span class="scrub-label" id="modelPartBoreLabel" data-scrub>Hole ⌀</span><input id="modelPartBore" type="number" step="0.1" min="0" value="4.2" aria-label="Hole diameter, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing" data-snap="0.5"><span class="scrub-label" data-scrub>Width</span><input id="modelPartBearingWidth" type="number" step="0.1" min="1.5" max="200" value="7" aria-label="Bearing width, mm"></label>
                <div style="display:contents" data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing"><label data-snap="1" data-tip="Number of rolling balls."><span class="scrub-label" id="modelPartElementsLabel" data-scrub>Balls</span><input id="modelPartElements" type="number" step="1" min="3" max="60" value="7" data-whole aria-label="Ball count"></label><label data-snap="0.1" data-tip="Ball diameter, mm."><span class="scrub-label" id="modelPartElementDiameterLabel" data-scrub>Ball ⌀</span><input id="modelPartElementDiameter" type="number" step="0.001" min="0.5" max="100" value="3.969" aria-label="Ball diameter, mm"></label><label data-bearing-kind="roller needle" data-snap="0.1" data-tip="Rolling element length, mm."><span class="scrub-label" data-scrub>Length</span><input id="modelPartElementLength" type="number" step="0.1" min="0.5" max="200" value="7.5" aria-label="Element length, mm"></label></div>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing"><span>Variant</span><select id="modelPartVariant" aria-label="Bearing variant"><option value="reference">Reference</option><option value="print" disabled>Print</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing"><span>Shields</span><select id="modelPartShields" aria-label="Bearing shields"><option value="none" selected>None</option><option value="both">Both</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing"><span>Cage</span><input id="modelPartCage" type="checkbox" checked aria-label="Bearing cage"></label>
                <label id="modelPartSeatWrap" data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing" data-tip="Select the body to cut the seat into."><span>Seat</span><input id="modelPartSeat" type="checkbox" aria-label="Cut bearing seat"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="bearing" data-bearing-seat="on"><span>Fit</span><select id="modelPartSeatFit" aria-label="Bearing seat fit"><option value="running">Running</option><option value="sliding" selected>Sliding</option><option value="press">Press</option></select></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="spacer"><span>Hollow</span><input id="modelPartHollow" type="checkbox" checked aria-label="Hollow"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="socket hex spacer shaft collar heat-set gt2" data-snap="0.5" data-tip="Under the head. 0 is the head alone. A socket starts at 25, a hex screw at 20. A GT2 pulley's belt width starts at 6."><span class="scrub-label" id="modelPartLengthLabel" data-scrub>Length</span><input id="modelPartLength" type="number" step="0.5" min="0" max="200" value="25" aria-label="Length under the head, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="nut washer shaft heat-set plate bracket bearing" data-snap="0.1" data-tip="Added to the hole, 0 to 1 mm."><span class="scrub-label" data-scrub>Allowance</span><input id="modelPartAllowance" type="number" step="0.05" min="0" max="1" value="0" aria-label="Hole allowance, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="heat-set" data-snap="0.1" data-tip="How much the top diameter is under the base."><span class="scrub-label" data-scrub>Taper</span><input id="modelPartTaper" type="number" step="0.1" min="0" max="2" value="0" aria-label="Taper, mm"></label>
                <label data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="collar" data-snap="0.1" data-tip="On +Y, into the bore. At most the width minus 1 mm."><span class="scrub-label" data-scrub>Set screw</span><input id="modelPartScrew" type="number" step="0.1" min="0" value="3" aria-label="Set screw diameter, mm"></label>
                <details class="stress-more model-part-more" id="modelPartMore" data-for="boolean create" data-with="primitive" data-prim="part" data-part-kind="nut socket hex washer spring">
                  <summary>More</summary>
                  <div class="model-fields">
                    <label data-part-kind="nut hex washer" data-snap="0.1" data-tip="0 uses the table row."><span class="scrub-label" data-scrub>Thickness</span><input id="modelPartThick" type="number" step="0.1" min="0" max="1000" value="0" aria-label="Thickness override, mm; 0 for the table row"></label>
                    <label data-part-kind="socket" data-snap="0.1" data-tip="0 uses the ISO 4762 head."><span class="scrub-label" data-scrub>Head ⌀</span><input id="modelPartHeadD" type="number" step="0.1" min="0" value="0" aria-label="Head diameter, mm; 0 for the table row"></label>
                    <label data-part-kind="socket" data-snap="0.1" data-tip="0 uses the ISO 4762 head."><span class="scrub-label" data-scrub>Head height</span><input id="modelPartHeadH" type="number" step="0.1" min="0" value="0" aria-label="Head height, mm; 0 for the table row"></label>
                    <label data-part-kind="socket" data-snap="0.1" data-tip="0 uses the ISO 4762 socket."><span class="scrub-label" data-scrub>Socket depth</span><input id="modelPartSocket" type="number" step="0.1" min="0" value="0" aria-label="Socket depth, mm; 0 for the table row"></label>
                    <label data-part-kind="spring" data-snap="0.5" data-tip="Optional rate in N/mm. 0 uses spring steel (79.3 GPa)."><span class="scrub-label" data-scrub>Rate</span><input id="modelPartRate" type="number" step="0.1" min="0" value="0" aria-label="Spring rate, N/mm; 0 for spring steel"></label>
                  </div>
                </details>
                <div class="modes model-place-by" id="modelPlaceBy" data-for="boolean" data-with="primitive" role="group" aria-label="Place X, Y, Z at">
                  <button class="btn mode on" type="button" data-place-by="corner" aria-pressed="true" data-tip="X, Y, Z are the min corner of the tool's box before its turn, the same for every kind">Corner</button>
                  <button class="btn mode" type="button" data-place-by="centre" aria-pressed="false" data-tip="X, Y, Z are the point the tool turns about: a box's middle, halfway up an axis, a sphere's centre">Centre</button>
                </div>
                <label data-for="boolean hole" data-hole="single" data-with="primitive" data-snap="1"><span class="scrub-label" data-scrub>X</span><input id="modelX" type="number" step="0.1" value="10" aria-label="Place x"></label>
                <label data-for="boolean hole" data-hole="single" data-with="primitive" data-snap="1"><span class="scrub-label" data-scrub>Y</span><input id="modelY" type="number" step="0.1" value="0" aria-label="Place y"></label>
                <label data-for="boolean hole" data-hole="single" data-with="primitive" data-snap="1"><span class="scrub-label" data-scrub>Z</span><input id="modelZ" type="number" step="0.1" value="0" aria-label="Place z"></label>
                <label data-for="boolean" data-with="primitive" data-prim="box ellipsoid cylinder cone torus wedge polygon tube gear part" data-snap="15"><span class="scrub-label" data-scrub>Turn X</span><input id="modelRx" type="number" step="1" value="0" aria-label="Turn about x, degrees"></label>
                <label data-for="boolean" data-with="primitive" data-prim="box ellipsoid cylinder cone torus wedge polygon tube gear part" data-snap="15"><span class="scrub-label" data-scrub>Turn Y</span><input id="modelRy" type="number" step="1" value="0" aria-label="Turn about y, degrees"></label>
                <label data-for="boolean" data-with="primitive" data-prim="box ellipsoid cylinder cone torus wedge polygon tube gear part" data-snap="15"><span class="scrub-label" data-scrub>Turn Z</span><input id="modelRz" type="number" step="1" value="0" aria-label="Turn about z, degrees"></label>
                <label data-for="split" data-snap="1"><span class="scrub-label" id="modelPlaneLabel" data-scrub>Plane Z</span><input id="modelPlane" type="number" step="any" value="5" aria-label="Split plane Z, mm"></label>
                <label data-for="split" data-snap="15"><span class="scrub-label" data-scrub>Tilt A°</span><input id="modelTiltA" type="number" step="1" min="-${SPLIT_TILT_MAX_DEG}" max="${SPLIT_TILT_MAX_DEG}" value="0" aria-label="Tilt A, degrees"></label>
                <label data-for="split" data-snap="15"><span class="scrub-label" data-scrub>Tilt B°</span><input id="modelTiltB" type="number" step="1" min="-${SPLIT_TILT_MAX_DEG}" max="${SPLIT_TILT_MAX_DEG}" value="0" aria-label="Tilt B, degrees"></label>
                <label data-for="fillet chamfer" data-snap="1"><span class="scrub-label" data-scrub>Size</span><input id="modelBlend" type="number" step="0.1" min="0" value="1" aria-label="Fillet or chamfer size"></label>
                <label data-for="blend">Side A tension<input id="modelBlendTensionA" type="range" min="0.2" max="3" step="0.05" value="1" aria-label="Side A tension"></label>
                <label data-for="blend">Side B tension<input id="modelBlendTensionB" type="range" min="0.2" max="3" step="0.05" value="1" aria-label="Side B tension"></label>
                <div data-for="sculpt" class="model-sculpt">
                  <p id="modelNurbsNote">Drag a pole, a row, or a column. Release commits the surface.</p>
                  <button type="button" id="modelNurbsNew" data-tip="A flat 8 × 8 bicubic surface, as a new object beside the others.">New NURBS surface</button>
                  <div class="sculpt-modes" role="group" aria-label="What a drag moves">
                    <button type="button" data-sculpt-mode="pole" aria-pressed="true">Pole</button>
                    <button type="button" data-sculpt-mode="row" aria-pressed="false">Row</button>
                    <button type="button" data-sculpt-mode="column" aria-pressed="false">Column</button>
                  </div>
                  <label data-tip="Poles within this distance of the selection follow it, less the farther they are. 0 moves the selection alone.">Falloff (mm)<input id="modelNurbsFalloff" type="range" min="0" max="80" step="1" value="0"></label>
                  <label class="sculpt-check" data-tip="Mirror each drag across the part's own X = 0 plane."><input id="modelNurbsSymmetry" type="checkbox" aria-describedby="modelNurbsSymmetryNote"> Symmetry (part X = 0)</label>
                  <p id="modelNurbsSymmetryNote" hidden></p>
                  <button type="button" id="modelNurbsMakeSymmetric" hidden data-tip="Each pole and its mirror pole meet halfway, so the surface is symmetric about the part's X = 0 plane.">Make symmetric</button>
                  <details>
                    <summary>Exact NURBS</summary>
                    <label>Degree U<input id="modelNurbsDegreeU" data-own-enter type="number" min="1" max="8" step="1" value="3"></label>
                    <label>Degree V<input id="modelNurbsDegreeV" data-own-enter type="number" min="1" max="8" step="1" value="3"></label>
                    <label data-tip="The selected pole's weight. Above 1 pulls the surface toward it.">Weight<input id="modelNurbsWeight" data-own-enter type="number" min="0.05" step="0.05" value="1"></label>
                    <label data-tip="Where Insert and Crease cut across the surface: 0 at one edge, 1 at the other.">Knot at<input id="modelNurbsParam" data-own-enter type="number" min="0" max="1" step="0.05" value="0.5"></label>
                    <button type="button" id="modelNurbsInsertU">Insert U knot</button>
                    <button type="button" id="modelNurbsInsertV">Insert V knot</button>
                    <button type="button" id="modelNurbsCreaseU">Crease U</button>
                    <button type="button" id="modelNurbsCreaseV">Crease V</button>
                    <button type="button" id="modelNurbsElevateU">Raise U degree</button>
                    <button type="button" id="modelNurbsElevateV">Raise V degree</button>
                  </details>
                </div>
                <!-- S3 (U5): Conic fullness rho and variable-radius stations along the edge. -->
                <label data-for="fillet" data-fillet-profile="conic" data-snap="0.05" data-tip="Conic fullness ρ: 0.05 flat, 0.5 parabolic, 0.95 very full."><span class="scrub-label" data-scrub>Conic ρ</span><input id="modelFilletRho" type="number" step="0.05" min="0.05" max="0.95" value="0.5" aria-label="Conic fullness rho"></label>
                <label data-for="fillet" data-fillet-var="1" data-snap="0.5" data-tip="Radius at the start of the edge (u = 0)."><span class="scrub-label" data-scrub>Start r</span><input id="modelFilletStart" type="number" step="0.1" min="0.05" value="1" aria-label="Variable fillet start radius"></label>
                <label data-for="fillet" data-fillet-var="1" data-snap="0.5" data-tip="Optional radius at the middle (u = 0.5). 0 tapers linearly."><span class="scrub-label" data-scrub>Middle r</span><input id="modelFilletMid" type="number" step="0.1" min="0" value="0" aria-label="Variable fillet middle radius"></label>
                <label data-for="fillet" data-fillet-var="1" data-snap="0.5" data-tip="Radius at the end of the edge (u = 1)."><span class="scrub-label" data-scrub>End r</span><input id="modelFilletEnd" type="number" step="0.1" min="0.05" value="3" aria-label="Variable fillet end radius"></label>
                <!-- Gaps 13: a chamfer's other side, by a distance or by an angle from the face Size runs along. -->
                <label data-for="chamfer" data-chamfer="two" data-snap="1" data-tip="Along the other face."><span class="scrub-label" data-scrub>Other side</span><input id="modelChamfer2" type="number" step="0.1" min="0" value="2" aria-label="Chamfer distance along the other face"></label>
                <label data-for="chamfer" data-chamfer="angle" data-snap="15" data-tip="From the face Size runs along."><span class="scrub-label" data-scrub>Angle°</span><input id="modelChamferAngle" type="number" step="1" min="1" max="89" value="45" aria-label="Chamfer angle from the first face, degrees"></label>
                <!-- P1: the distance, typed. A drag writes the same field. -->
                <label data-for="pushpull" data-snap="1"><span class="scrub-label" data-scrub>Distance</span><input id="modelPull" type="number" step="0.1" value="0" aria-label="Push or pull distance, mm"></label>
                <label id="modelPullDiameterRow" hidden><span>Diameter</span><input id="modelPullDiameter" type="number" step="0.1" min="0" aria-label="Cylinder diameter, mm"></label>
                <!-- A5: the step, by its row or by its number. The number has no data-for, so the drag checklist stays on Size. -->
                <label data-for="fillet chamfer" data-when="step" data-wide><span>Step</span><select id="modelEdgeStep" aria-label="History step"></select></label>
                <label data-when="step" data-snap="1"><span class="scrub-label" data-scrub>Step number</span><input id="modelEdgeNode" type="number" step="1" min="0" value="0" data-whole aria-label="Step number"></label>
                <label data-for="hole" data-snap="1"><span class="scrub-label" data-scrub>Diameter</span><input id="modelHoleR" type="number" step="0.1" min="0" value="4" aria-label="Hole diameter" data-diameter></label>
                <label data-for="hole" data-snap="1"><span class="scrub-label" data-scrub>Depth</span><input id="modelHoleD" type="number" step="0.1" min="0" value="12" aria-label="Hole depth"></label>
                <label data-for="hole"><span class="scrub-label">Screw</span><select id="modelScrew" aria-label="Screw size: a clearance hole through, counterbored for a socket head" data-tip="A clearance hole through, counterbored for a socket head cap screw"><option value="" disabled>Custom</option>${SCREWS.map((screw) => `<option value="${screw.name}">${screw.name}</option>`).join("")}</select></label>
                <label data-for="hole" data-bore data-snap="1"><span class="scrub-label" data-scrub>Bore diameter</span><input id="modelBoreR" type="number" step="0.1" min="0" value="8" aria-label="Counterbore diameter" data-diameter></label>
                <label data-for="hole" data-bore data-snap="1"><span class="scrub-label" data-scrub>Bore depth</span><input id="modelBoreD" type="number" step="0.1" min="0" value="3" aria-label="Counterbore depth"></label>
                <!-- A2 shell -->
                <label data-for="shell" data-snap="1"><span class="scrub-label" data-scrub>Thickness</span><input id="modelShell" type="number" step="0.1" min="0.05" value="1" aria-label="Wall thickness"></label>
                <label data-for="draft" data-snap="0.1"><span class="scrub-label" data-scrub>Angle</span><input id="modelDraft" type="number" step="0.1" min="-30" max="30" value="0" aria-label="Draft angle"></label>
                <label data-for="draft" data-snap="0.1"><span class="scrub-label" data-scrub>Pull X</span><input id="modelDraftPullX" type="number" step="0.1" value="0" aria-label="Pull X"></label>
                <label data-for="draft" data-snap="0.1"><span class="scrub-label" data-scrub>Pull Y</span><input id="modelDraftPullY" type="number" step="0.1" value="0" aria-label="Pull Y"></label>
                <label data-for="draft" data-snap="0.1"><span class="scrub-label" data-scrub>Pull Z</span><input id="modelDraftPullZ" type="number" step="0.1" value="1" aria-label="Pull Z"></label>
                <label data-for="scale" data-snap="0.5"><span class="scrub-label" data-scrub>Factor</span><input id="modelFactor" type="number" step="0.1" min="0.1" max="20" value="2" aria-label="Uniform scale"></label>
                <!-- --- docs/plan-kicad-parts.md D7. Set origin, in the part's own frame: this point becomes 0, 0, 0, then the part turns about it. --- -->
                <label data-for="origin" data-snap="1" data-tip="In the part's own frame: this point becomes 0, 0, 0."><span class="scrub-label" data-scrub>X</span><input id="modelOriginX" type="number" step="0.1" value="0" aria-label="New origin, part x"></label>
                <label data-for="origin" data-snap="1" data-tip="In the part's own frame: this point becomes 0, 0, 0."><span class="scrub-label" data-scrub>Y</span><input id="modelOriginY" type="number" step="0.1" value="0" aria-label="New origin, part y"></label>
                <label data-for="origin" data-snap="1" data-tip="In the part's own frame: this point becomes 0, 0, 0."><span class="scrub-label" data-scrub>Z</span><input id="modelOriginZ" type="number" step="0.1" value="0" aria-label="New origin, part z"></label>
                <label data-for="origin" data-snap="15" data-tip="Then the part turns about the new origin: X first, then Y, then Z."><span class="scrub-label" data-scrub>Turn X</span><input id="modelOriginRx" type="number" step="1" value="0" aria-label="Turn the part about x, degrees"></label>
                <label data-for="origin" data-snap="15" data-tip="Then the part turns about the new origin: X first, then Y, then Z."><span class="scrub-label" data-scrub>Turn Y</span><input id="modelOriginRy" type="number" step="1" value="0" aria-label="Turn the part about y, degrees"></label>
                <label data-for="origin" data-snap="15" data-tip="Then the part turns about the new origin: X first, then Y, then Z."><span class="scrub-label" data-scrub>Turn Z</span><input id="modelOriginRz" type="number" step="1" value="0" aria-label="Turn the part about z, degrees"></label>
                <label data-for="measure" data-snap="1"><span class="scrub-label" data-scrub>A X</span><input id="modelAx" type="number" step="0.1" value="0" aria-label="Point A x"></label>
                <label data-for="measure" data-snap="1"><span class="scrub-label" data-scrub>A Y</span><input id="modelAy" type="number" step="0.1" value="0" aria-label="Point A y"></label>
                <label data-for="measure" data-snap="1"><span class="scrub-label" data-scrub>A Z</span><input id="modelAz" type="number" step="0.1" value="0" aria-label="Point A z"></label>
                <label data-for="measure" data-snap="1"><span class="scrub-label" data-scrub>B X</span><input id="modelBx" type="number" step="0.1" value="0" aria-label="Point B x"></label>
                <label data-for="measure" data-snap="1"><span class="scrub-label" data-scrub>B Y</span><input id="modelBy" type="number" step="0.1" value="0" aria-label="Point B y"></label>
                <label data-for="measure" data-snap="1"><span class="scrub-label" data-scrub>B Z</span><input id="modelBz" type="number" step="0.1" value="0" aria-label="Point B z"></label>
                <label data-for="place" data-snap="1"><span class="scrub-label" data-scrub>X</span><input id="modelPlaceX" type="number" step="0.1" value="0" aria-label="Move in model space x"></label>
                <label data-for="place" data-snap="1"><span class="scrub-label" data-scrub>Y</span><input id="modelPlaceY" type="number" step="0.1" value="0" aria-label="Move in model space y"></label>
                <label data-for="place" data-snap="1"><span class="scrub-label" data-scrub>Z</span><input id="modelPlaceZ" type="number" step="0.1" value="0" aria-label="Move in model space z"></label>
                <label data-for="place" data-snap="15"><span class="scrub-label" data-scrub>Turn X</span><input id="modelPlaceRx" type="number" step="1" value="0" aria-label="Turn in model space about x, degrees"></label>
                <label data-for="place" data-snap="15"><span class="scrub-label" data-scrub>Turn Y</span><input id="modelPlaceRy" type="number" step="1" value="0" aria-label="Turn in model space about y, degrees"></label>
                <label data-for="place" data-snap="15"><span class="scrub-label" data-scrub>Turn Z</span><input id="modelPlaceRz" type="number" step="1" value="0" aria-label="Turn in model space about z, degrees"></label>
                <div class="model-align" id="modelAlign" data-for="place">
                  <label><span class="scrub-label">Align to…</span><select id="modelAlignTo" aria-label="Align to"></select></label>
                  <label><span class="scrub-label">How</span><select id="modelAlignHow" aria-label="Align how"></select></label>
                  <button class="btn" id="modelAlignGo" type="button" data-tip="Move the open part to line up with the pick, as one Place step.">Align</button>
                </div>
                <label data-for="workplane" data-snap="1"><span class="scrub-label" data-scrub>X</span><input id="modelWpX" type="number" step="0.1" value="0" aria-label="Workplane origin, model x"></label>
                <label data-for="workplane" data-snap="1"><span class="scrub-label" data-scrub>Y</span><input id="modelWpY" type="number" step="0.1" value="0" aria-label="Workplane origin, model y"></label>
                <label data-for="workplane" data-snap="1"><span class="scrub-label" data-scrub>Z</span><input id="modelWpZ" type="number" step="0.1" value="0" aria-label="Workplane origin, model z"></label>
                <label data-for="workplane" data-snap="15"><span class="scrub-label" data-scrub>Turn X</span><input id="modelWpRx" type="number" step="1" value="0" aria-label="Turn the workplane about model x, degrees"></label>
                <label data-for="workplane" data-snap="15"><span class="scrub-label" data-scrub>Turn Y</span><input id="modelWpRy" type="number" step="1" value="0" aria-label="Turn the workplane about model y, degrees"></label>
                <label data-for="workplane" data-snap="15"><span class="scrub-label" data-scrub>Turn Z</span><input id="modelWpRz" type="number" step="1" value="0" aria-label="Turn the workplane about model z, degrees"></label>
                <!-- A3 composite features. Each number is one line: the drag checklist reads it that way. -->
                <label data-for="pocket boss" data-shape="rect arch" data-snap="1" data-tip="U size."><span class="scrub-label" data-scrub>Width</span><input id="modelFeatW" type="number" step="0.1" min="0.1" max="1000" value="10" aria-label="U size"></label>
                <label data-for="pocket boss" data-shape="rect arch" data-snap="1" data-tip="V size."><span class="scrub-label" data-scrub>Height</span><input id="modelFeatH" type="number" step="0.1" min="0.1" max="1000" value="10" aria-label="V size"></label>
                <label data-for="pocket boss" data-shape="rect" data-snap="0.5" data-tip="Rounds the four corners. 0 is sharp."><span class="scrub-label" data-scrub>Corner r</span><input id="modelFeatR" type="number" step="0.1" min="0" max="500" value="0" aria-label="Corner radius"></label>
                <label data-for="pocket boss" data-shape="circle" data-snap="1" data-tip="Circle."><span class="scrub-label" data-scrub>Diameter</span><input id="modelFeatDia" type="number" step="0.1" min="0.1" max="1000" value="10" aria-label="Circle"></label>
                <label data-for="pocket boss texture array ribs text" data-snap="1"><span class="scrub-label" data-scrub>Depth</span><input id="modelFeatDepth" type="number" step="0.1" min="0.1" max="1000" value="2" aria-label="Depth"></label>
                <label data-for="pocket boss text" data-flat="1" data-snap="1" data-tip="Centre on the face."><span class="scrub-label" data-scrub>U</span><input id="modelFeatU" type="number" step="0.1" value="0" aria-label="Position along U"></label>
                <label data-for="pocket boss text" data-flat="1" data-snap="1" data-tip="Centre on the face."><span class="scrub-label" data-scrub>V</span><input id="modelFeatV" type="number" step="0.1" value="0" aria-label="Position along V"></label>
                <label data-for="pocket" data-snap="1" data-tip="Count."><span class="scrub-label" data-scrub>Bars across</span><input id="modelFeatBarsV" type="number" step="1" min="0" max="20" value="0" data-whole aria-label="Vertical bars"></label>
                <label data-for="pocket" data-snap="1" data-tip="Count."><span class="scrub-label" data-scrub>Bars along</span><input id="modelFeatBarsH" type="number" step="1" min="0" max="20" value="0" data-whole aria-label="Horizontal bars"></label>
                <label data-for="pocket" data-snap="1" data-tip="Default 1."><span class="scrub-label" data-scrub>Bar width</span><input id="modelFeatBarW" type="number" step="0.1" min="0.1" max="50" value="1" aria-label="Bar width, default 1"></label>
                <label data-for="texture" data-snap="1" data-tip="[U, V] tile size."><span class="scrub-label" data-scrub>Pitch U</span><input id="modelTexPitchU" type="number" step="0.1" min="0.1" value="5" aria-label="Pitch along U"></label>
                <label data-for="texture" data-snap="1" data-tip="[U, V] tile size."><span class="scrub-label" data-scrub>Pitch V</span><input id="modelTexPitchV" type="number" step="0.1" min="0.1" value="5" aria-label="Pitch along V"></label>
                <label data-for="texture" data-snap="1" data-tip="Default 0.8."><span class="scrub-label" data-scrub>Groove</span><input id="modelTexGroove" type="number" step="0.1" min="0.1" max="20" value="0.8" aria-label="Groove width, default 0.8"></label>
                <label data-for="array" data-cell="rect" data-snap="1" data-tip="U size."><span class="scrub-label" data-scrub>Cell width</span><input id="modelArrW" type="number" step="0.1" min="0.1" max="500" value="4" aria-label="Cell width along U"></label>
                <label data-for="array" data-cell="rect" data-snap="1" data-tip="V size."><span class="scrub-label" data-scrub>Cell height</span><input id="modelArrH" type="number" step="0.1" min="0.1" max="500" value="3" aria-label="Cell height along V"></label>
                <label data-for="array" data-cell="circle" data-snap="1" data-tip="Circle."><span class="scrub-label" data-scrub>Diameter</span><input id="modelArrDia" type="number" step="0.1" min="0.1" max="500" value="4" aria-label="Cell diameter"></label>
                <label data-for="array" data-cell="polygon" data-snap="1" data-tip="Polygon."><span class="scrub-label" data-scrub>Sides</span><input id="modelArrSides" type="number" step="1" min="3" max="64" value="6" data-whole aria-label="Polygon sides"></label>
                <label data-for="array" data-cell="polygon" data-snap="1" data-tip="Polygon corners."><span class="scrub-label" data-scrub>Across</span><input id="modelArrAcross" type="number" step="0.1" min="0.1" max="500" value="4" aria-label="Width across corners"></label>
                <label data-for="array" data-snap="15" data-tip="Cell turn."><span class="scrub-label" data-scrub>Turn</span><input id="modelArrTurn" type="number" step="1" min="-360" max="360" value="0" aria-label="Cell turn, degrees"></label>
                <label data-for="array" data-snap="1" data-tip="[U, V] cell spacing."><span class="scrub-label" data-scrub>Pitch U</span><input id="modelArrPitchU" type="number" step="0.1" min="0.1" value="6" aria-label="Cell spacing along U"></label>
                <label data-for="array" data-snap="1" data-tip="[U, V] cell spacing."><span class="scrub-label" data-scrub>Pitch V</span><input id="modelArrPitchV" type="number" step="0.1" min="0.1" value="5" aria-label="Cell spacing along V"></label>
                <label data-for="array" data-snap="15" data-tip="Turns the layout in the face."><span class="scrub-label" data-scrub>Angle</span><input id="modelArrAngle" type="number" step="1" min="-360" max="360" value="0" aria-label="Layout angle, degrees"></label>
                <label data-for="array" data-snap="1" data-tip="Kept from the face's edges."><span class="scrub-label" data-scrub>Margin</span><input id="modelArrMargin" type="number" step="0.1" min="0" max="100" value="0" aria-label="Margin from the face's edges"></label>
                <label data-for="ribs" data-snap="1" data-tip="Rib width."><span class="scrub-label" data-scrub>Width</span><input id="modelRibWidth" type="number" step="0.1" min="0.1" max="100" value="1.2" aria-label="Rib width"></label>
                <label data-for="ribs" data-snap="1" data-tip="Centre spacing."><span class="scrub-label" data-scrub>Pitch</span><input id="modelRibPitch" type="number" step="0.1" min="0.1" max="1000" value="4" aria-label="Centre spacing"></label>
                <label data-for="ribs" data-snap="1" data-tip="Or this many, evenly."><span class="scrub-label" data-scrub>Count</span><input id="modelRibCount" type="number" step="1" min="0" max="200" value="0" data-whole aria-label="How many ribs, evenly. 0 uses the pitch"></label>
                <label data-for="ribs" data-snap="15" data-tip="Turns the layout in the face."><span class="scrub-label" data-scrub>Angle</span><input id="modelRibAngle" type="number" step="1" min="-360" max="360" value="0" aria-label="Rib angle, degrees"></label>
                <label data-for="ribs" data-snap="1" data-tip="Kept from the face's edges."><span class="scrub-label" data-scrub>Margin</span><input id="modelRibMargin" type="number" step="0.1" min="0" max="100" value="0" aria-label="Margin from the face's edges"></label>
                <label data-for="text" data-snap="1" data-tip="Capitals, mm."><span class="scrub-label" data-scrub>Height</span><input id="modelTextHeight" type="number" step="0.1" min="0.1" max="500" value="6" aria-label="Capitals, mm"></label>
                <label data-for="text" data-fontkind="stroke" data-snap="1" data-tip="Default height × 0.15."><span class="scrub-label" data-scrub>Stroke</span><input id="modelTextStroke" type="number" step="0.1" min="0.1" max="100" value="0.9" aria-label="Stroke width, default height × 0.15"></label>
                <label data-for="text" data-fontkind="stroke" data-snap="1" data-tip="Default height / 3."><span class="scrub-label" data-scrub>Spacing</span><input id="modelTextSpace" type="number" step="0.1" min="0" max="100" value="2" aria-label="Spacing, default height / 3"></label>
                <label data-for="text" data-fontkind="outline" data-snap="0.1" data-tip="Added after every letter, on top of the font's own kerning."><span class="scrub-label" data-scrub>Letter spacing</span><input id="modelTextTrack" type="number" step="0.1" min="-50" max="100" value="0" aria-label="Letter spacing, mm after every letter"></label>
                <label data-for="text" data-fontkind="lines" data-snap="0.1" data-tip="Capital heights between lines. Default 1.3."><span class="scrub-label" data-scrub>Line spacing</span><input id="modelTextLines" type="number" step="0.1" min="0" max="10" value="1.3" aria-label="Line spacing, capital heights between lines"></label>
                <label data-for="text" data-fontkind="variable" data-snap="10" data-tip="The weight of a variable font: 100 light, 400 regular, 700 bold, 900 black."><span class="scrub-label" data-scrub>Weight</span><input id="modelTextWeight" type="number" step="10" min="1" max="1000" value="400" aria-label="Weight of the variable font"></label>
                <label data-for="text" data-snap="15" data-tip="Turns the layout in the face."><span class="scrub-label" data-scrub>Angle</span><input id="modelTextAngle" type="number" step="1" min="-360" max="360" value="0" aria-label="Text angle, degrees"></label>
                <!-- end A3 -->
                <!-- --- A4 pattern and mirror. Each number is one line: the drag checklist reads it that way. --- -->
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="The first direction, in model space."><span class="scrub-label" data-scrub>Step X</span><input id="modelPatSx" type="number" step="0.1" value="10" aria-label="Step along X"></label>
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="The first direction, in model space."><span class="scrub-label" data-scrub>Step Y</span><input id="modelPatSy" type="number" step="0.1" value="0" aria-label="Step along Y"></label>
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="The first direction, in model space."><span class="scrub-label" data-scrub>Step Z</span><input id="modelPatSz" type="number" step="0.1" value="0" aria-label="Step along Z"></label>
                <label data-for="pattern" data-snap="1" data-tip="Copies, including the original."><span class="scrub-label" data-scrub>Count</span><input id="modelPatCount" type="number" step="1" min="1" max="200" value="6" data-whole aria-label="Copies, including the original"></label>
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="A second direction. Count 1 leaves it out."><span class="scrub-label" data-scrub>Step 2 X</span><input id="modelPatS2x" type="number" step="0.1" value="0" aria-label="Second step along X"></label>
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="A second direction. Count 1 leaves it out."><span class="scrub-label" data-scrub>Step 2 Y</span><input id="modelPatS2y" type="number" step="0.1" value="0" aria-label="Second step along Y"></label>
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="A second direction. Count 1 leaves it out."><span class="scrub-label" data-scrub>Step 2 Z</span><input id="modelPatS2z" type="number" step="0.1" value="0" aria-label="Second step along Z"></label>
                <label data-for="pattern" data-mode="linear" data-snap="1" data-tip="Copies in the second direction. 1 leaves it out."><span class="scrub-label" data-scrub>Count 2</span><input id="modelPatCount2" type="number" step="1" min="1" max="200" value="1" data-whole aria-label="Copies in the second direction"></label>
                <label data-for="pattern" data-mode="polar" data-snap="15" data-tip="360 spaces the copies evenly around the whole turn."><span class="scrub-label" data-scrub>Angle</span><input id="modelPatAngle" type="number" step="1" min="-360" max="360" value="360" aria-label="Total angle, degrees"></label>
                <label data-for="pattern" data-mode="polar" data-snap="1" data-tip="The centre the copies turn about."><span class="scrub-label" data-scrub>Centre X</span><input id="modelPatCx" type="number" step="0.1" value="0" aria-label="Centre x"></label>
                <label data-for="pattern" data-mode="polar" data-snap="1" data-tip="The centre the copies turn about."><span class="scrub-label" data-scrub>Centre Y</span><input id="modelPatCy" type="number" step="0.1" value="0" aria-label="Centre y"></label>
                <label data-for="pattern" data-mode="polar" data-snap="1" data-tip="The centre the copies turn about."><span class="scrub-label" data-scrub>Centre Z</span><input id="modelPatCz" type="number" step="0.1" value="0" aria-label="Centre z"></label>
                <label data-for="pattern" data-mode="path" data-snap="1" data-tip="The last point. Add point keeps it."><span class="scrub-label" data-scrub>Point X</span><input id="modelPatPx" type="number" step="0.1" value="0" aria-label="Path point x"></label>
                <label data-for="pattern" data-mode="path" data-snap="1" data-tip="The last point. Add point keeps it."><span class="scrub-label" data-scrub>Point Y</span><input id="modelPatPy" type="number" step="0.1" value="0" aria-label="Path point y"></label>
                <label data-for="pattern" data-mode="path" data-snap="1" data-tip="The last point. Add point keeps it."><span class="scrub-label" data-scrub>Point Z</span><input id="modelPatPz" type="number" step="0.1" value="0" aria-label="Path point z"></label>
                <label data-for="mirror" data-snap="1" data-tip="A point the plane passes through."><span class="scrub-label" data-scrub>Plane X</span><input id="modelMirX" type="number" step="0.1" value="0" aria-label="Plane point x"></label>
                <label data-for="mirror" data-snap="1" data-tip="A point the plane passes through."><span class="scrub-label" data-scrub>Plane Y</span><input id="modelMirY" type="number" step="0.1" value="0" aria-label="Plane point y"></label>
                <label data-for="mirror" data-snap="1" data-tip="A point the plane passes through."><span class="scrub-label" data-scrub>Plane Z</span><input id="modelMirZ" type="number" step="0.1" value="0" aria-label="Plane point z"></label>
                <!-- --- end A4 --- -->
              </div>
              <!-- A5: which of the step's edges. The line names the row, "Edges of: Roof (convex)". -->
              <div class="modes" id="modelEdgeFilter" data-for="fillet chamfer" data-when="step" role="group" aria-label="Which edges">
                <button class="btn mode on" id="modelEdgeAll" type="button" data-edge-filter="all" aria-pressed="true">All</button>
                <button class="btn mode" id="modelEdgeConvex" type="button" data-edge-filter="convex" aria-pressed="false">Convex</button>
                <button class="btn mode" id="modelEdgeConcave" type="button" data-edge-filter="concave" aria-pressed="false">Concave</button>
              </div>
              <p class="model-note" id="modelEdgeOf" data-for="fillet chamfer" data-when="step" hidden></p>
              <div class="modes" id="modelAcrossModes" data-for="boolean create" data-with="primitive" data-prim="polygon" role="group" aria-label="Width across">
                <button class="btn mode" id="modelCorners" type="button" aria-pressed="false" data-tip="Size the polygon from corner to corner">Corners</button>
                <button class="btn mode on" id="modelFlats" type="button" aria-pressed="true" data-tip="Size the polygon from flat to flat, as a nut is sized">Flats</button>
              </div>
              <div class="modes" data-for="boolean" role="group" aria-label="Boolean">
                <button class="btn mode on" id="modelFuse" type="button" aria-pressed="true">Fuse</button>
                <button class="btn mode" id="modelCut" type="button" aria-pressed="false">Cut</button>
                <button class="btn mode" id="modelCommon" type="button" aria-pressed="false">Common</button>
              </div>
              <label class="model-keep" data-for="place" data-tip="While you turn the part with the rings, snap it to the flat face that touches most, near the angle you hold, resting where it stood. Prepare's switch too."><input id="modelSettleOn" type="checkbox"> Settle on the bed</label>
              <label class="model-keep" data-for="boolean" data-with="object"><input id="modelKeepTool" type="checkbox"> Keep the tool object</label>
              <!-- --- F4. One hole per sketch point. The origin fields stay in the markup for a single hole. --- -->
              <p class="model-note" id="modelHolePoints" data-for="hole" data-hole="points" hidden></p>
              <div class="model-hole-opts" data-for="hole">
                <label class="model-keep"><input id="modelThrough" type="checkbox"> Through all</label>
                <label class="model-keep"><input id="modelCounterbore" type="checkbox"> Counterbore</label>
              </div>
              <label class="model-keep" data-for="fillet" data-tip="Taper the fillet radius along the edge (Start, optional Middle, End)."><input id="modelFilletVariable" type="checkbox"> Variable radius</label>
              <p class="model-note" id="modelChamferSide" data-for="chamfer" data-chamfer="two angle">Size runs along each edge's upper face.</p>
              <label class="model-keep" data-for="chamfer" data-chamfer="two angle"><input id="modelChamferFlip" type="checkbox"> Flip the sides</label>
              <!-- A2 shell -->
              <p class="model-note" id="modelShellFaces" data-for="shell"></p>
              <label class="model-keep" data-for="shell"><input id="modelShellClosed" type="checkbox"> Keep it closed (hollow inside)</label>
              <!-- A3 composite features -->
              <div class="modes" id="modelFeatShape" data-for="pocket boss" role="group" aria-label="Shape" data-tip="rect, circle, arch.">
                <button class="btn mode on" type="button" data-shape="rect" aria-pressed="true">Rect</button>
                <button class="btn mode" type="button" data-shape="circle" aria-pressed="false">Circle</button>
                <button class="btn mode" type="button" data-shape="arch" aria-pressed="false">Arch</button>
              </div>
              <div class="modes" id="modelFeatFrom" data-for="pocket boss text" role="group" aria-label="From" data-tip="U, V = 0 at the face centre, min corner, or bottom or top edge middle.">
                <button class="btn mode on" type="button" data-from="centre" aria-pressed="true">Centre</button>
                <button class="btn mode" type="button" data-from="corner" aria-pressed="false">Corner</button>
                <button class="btn mode" type="button" data-from="bottom" aria-pressed="false">Bottom</button>
                <button class="btn mode" type="button" data-from="top" aria-pressed="false">Top</button>
              </div>
              <div class="modes" id="modelTexPattern" data-for="texture" role="group" aria-label="Pattern" data-tip="brick and shingle stagger rows.">
                <button class="btn mode on" type="button" data-pattern="lines" aria-pressed="true">Lines</button>
                <button class="btn mode" type="button" data-pattern="grid" aria-pressed="false">Grid</button>
                <button class="btn mode" type="button" data-pattern="brick" aria-pressed="false">Brick</button>
                <button class="btn mode" type="button" data-pattern="shingle" aria-pressed="false">Shingle</button>
              </div>
              <div class="modes" id="modelArrCell" data-for="array" role="group" aria-label="Cell" data-tip="Default rect.">
                <button class="btn mode on" type="button" data-cell="rect" aria-pressed="true">Rect</button>
                <button class="btn mode" type="button" data-cell="circle" aria-pressed="false">Circle</button>
                <button class="btn mode" type="button" data-cell="polygon" aria-pressed="false">Polygon</button>
              </div>
              <div class="modes" id="modelArrFit" data-for="array" role="group" aria-label="Fit" data-tip="Whole cell on the face (default), or its centre.">
                <button class="btn mode on" type="button" data-fit="inside" aria-pressed="true">Inside</button>
                <button class="btn mode" type="button" data-fit="centre" aria-pressed="false">Centre</button>
              </div>
              <label class="model-keep" data-for="array" data-tip="Every other row half a pitch over."><input id="modelArrStagger" type="checkbox"> Stagger</label>
              <div class="modes" id="modelRibAlong" data-for="ribs" role="group" aria-label="Along" data-tip="u is level (default).">
                <button class="btn mode on" type="button" data-along="u" aria-pressed="true">Along U</button>
                <button class="btn mode" type="button" data-along="v" aria-pressed="false">Along V</button>
              </div>
              <div class="modes" id="modelFeatOp" data-for="array ribs" role="group" aria-label="Raise or cut" data-tip="fuse raises (default); cut recesses.">
                <button class="btn mode on" type="button" data-op="fuse" aria-pressed="true">Raise</button>
                <button class="btn mode" type="button" data-op="cut" aria-pressed="false">Cut</button>
              </div>
              <!-- Text with real fonts: the font picker draws each name in its own font; the bold, italic and size follow it. -->
              <div class="model-fonts" id="modelTextFont" data-for="text" role="group" aria-label="Font" data-tip="Stroke, Line and the Hershey fonts are single-stroke fonts. The others are real outline fonts.">
                ${PEN_FONTS.map((pen) => `<button class="btn mode font-pick" type="button" data-font="${pen.id}" aria-pressed="false" data-tip="${pen.about}">${pen.name}</button>`).join("\n                ")}
                ${TEXT_FONTS.map((font) => `<button class="btn mode font-pick${font.id === DEFAULT_TEXT_FONT ? " on" : ""}" type="button" data-font="${font.id}@${font.version}" aria-pressed="${font.id === DEFAULT_TEXT_FONT}" style="font-family: '${font.family}', sans-serif" data-tip="${font.about}">${font.name}</button>`).join("\n                ")}
                <span class="font-user-host" id="modelTextUserFonts" role="presentation"></span>
              </div>
              <!-- Text milestone 4: the person's own fonts. Add font file… reads a TrueType or OpenType file; it is kept in the font library and saved in the project. -->
              <div class="model-font-tools" data-for="text">
                <button class="btn" type="button" id="modelTextAddFont" data-tip="Pick a TrueType (.ttf), OpenType (.otf) or collection (.ttc) file. It is kept in your font library and saved in the project, so the project opens the same on another computer.">Add font file…</button>
                <input id="modelTextFontFile" type="file" accept=".ttf,.otf,.ttc,font/ttf,font/otf" hidden>
                <select id="modelTextFace" aria-label="Which font of this collection" hidden></select>
              </div>
              <p class="model-note model-text-licence" id="modelTextLicence" data-for="text" data-fontkind="outline" role="status" hidden></p>
              <p class="model-font-sample" id="modelTextSample" data-for="text" data-fontkind="outline" aria-hidden="true"></p>
              <div class="modes" id="modelTextStyle" data-for="text" data-fontkind="outline" role="group" aria-label="Style" data-tip="Regular, bold, italic. A font with no italic is slanted; one with no bold is refused.">
                <button class="btn mode" type="button" data-style="regular" aria-pressed="false">Regular</button>
                <button class="btn mode on" type="button" data-style="bold" aria-pressed="true">Bold</button>
                <button class="btn mode" type="button" data-style="italic" aria-pressed="false">Italic</button>
                <button class="btn mode" type="button" data-style="bold-italic" aria-pressed="false">Bold italic</button>
              </div>
              <label class="model-text-box" data-for="text" data-tip="Any letters the font has. Enter starts a new line; Ctrl+Enter applies. Stroke takes A-Z, 0-9, space, -+.,:!?/'&amp;; Line adds lowercase."><span class="scrub-label">Text</span><textarea id="modelFeatText" rows="2" maxlength="400" spellcheck="false" aria-label="Text, Enter for a new line, Ctrl+Enter to apply">A</textarea></label>
              <div class="modes" id="modelTextAlign" data-for="text" role="group" aria-label="Align" data-tip="Each line: at is its middle, start or end.">
                <button class="btn mode on" type="button" data-align="centre" aria-pressed="true">Centre</button>
                <button class="btn mode" type="button" data-align="left" aria-pressed="false">Left</button>
                <button class="btn mode" type="button" data-align="right" aria-pressed="false">Right</button>
              </div>
              <!-- Text on a curved face: shown while one is picked. U and V (the flat face's position) are hidden then; a click places the text.
                   Around and Along are for a cylinder or a cone; U, V, Wrap and Project for a sphere, a torus or a freeform face. -->
              <div class="modes" id="modelTextWay" data-for="text" data-round="1" data-curved="round" role="group" aria-label="Direction" data-tip="Around reads round the part, like a label. Along runs the letters up the part.">
                <button class="btn mode on" type="button" data-way="around" aria-pressed="true">Around</button>
                <button class="btn mode" type="button" data-way="axis" aria-pressed="false">Along</button>
              </div>
              <div class="modes" id="modelTextDir" data-for="text" data-round="1" data-curved="skin" role="group" aria-label="Direction" data-tip="Which way the first line runs from the anchor: along the face's U or along its V.">
                <button class="btn mode on" type="button" data-dir="u" aria-pressed="true">Along U</button>
                <button class="btn mode" type="button" data-dir="v" aria-pressed="false">Along V</button>
              </div>
              <div class="modes" id="modelTextWrap" data-for="text" data-round="1" data-curved="skin" role="group" aria-label="Wrap or project" data-tip="Wrap lays the letters along the surface and keeps their size. Project pushes them straight onto it from the front, like a slide, and stretches them on slopes.">
                <button class="btn mode on" type="button" data-wrap="wrap" aria-pressed="true">Wrap</button>
                <button class="btn mode" type="button" data-wrap="project" aria-pressed="false">Project</button>
              </div>
              <label class="model-keep" data-for="text" data-round="1" data-tip="Turns the text half way about its anchor: it reads the other way round, upside down."><input id="modelTextFlip" type="checkbox"> Flip</label>
              <p class="model-note model-text-anchor" id="modelTextAnchor" data-for="text" data-round="1" role="status"><span id="modelTextAnchorText">In the middle of the face. Click the face to place the text.</span> <button class="btn" id="modelTextCentre" type="button" data-tip="Put the text in the middle of the face, across from its seam.">Centre on the face</button></p>
              <div class="modes" id="modelTextOp" data-for="text" role="group" aria-label="Raise or engrave" data-tip="fuse raises (default); cut recesses.">
                <button class="btn mode on" type="button" data-op="fuse" aria-pressed="true">Raise</button>
                <button class="btn mode" type="button" data-op="cut" aria-pressed="false">Engrave</button>
              </div>
              <p class="model-note model-text-thin" id="modelTextThin" data-for="text" data-fontkind="lines" role="status" hidden></p>
              <!-- end A3 -->
              <!-- --- A4 pattern and mirror --- -->
              <p class="model-note" id="modelRepeatOf" data-for="pattern mirror"></p>
              <div class="modes" id="modelPatMode" data-for="pattern" role="group" aria-label="Pattern">
                <button class="btn mode on" type="button" data-pat="linear" aria-pressed="true">Linear</button>
                <button class="btn mode" type="button" data-pat="polar" aria-pressed="false">Polar</button>
                <button class="btn mode" type="button" data-pat="path" aria-pressed="false">Path</button>
              </div>
              <div class="modes" id="modelPatAxis" data-for="pattern" data-mode="polar" role="group" aria-label="Axis">
                <button class="btn mode" type="button" data-axis="x" aria-pressed="false">X</button>
                <button class="btn mode" type="button" data-axis="y" aria-pressed="false">Y</button>
                <button class="btn mode on" type="button" data-axis="z" aria-pressed="true">Z</button>
                <button class="btn mode" type="button" data-axis="pick" aria-pressed="false" data-tip="An edge, or a cylinder or a cone">Edge</button>
              </div>
              <p class="model-note" id="modelPathList" data-for="pattern" data-mode="path"></p>
              <div class="modes" id="modelPathActions" data-for="pattern" data-mode="path" role="group" aria-label="Path points">
                <button class="btn" id="modelPathAdd" type="button">Add point</button>
                <button class="btn" id="modelPathDrop" type="button">Remove last</button>
              </div>
              <label class="model-keep" data-for="pattern" data-mode="path" data-tip="Each copy turns to follow the path."><input id="modelPatAlign" type="checkbox" checked> Align to the path</label>
              <label class="model-keep" data-for="pattern" data-tip="Much faster for many copies. The copies are checked together, not one by one."><input id="modelPatCombine" type="checkbox"> Build all copies at once</label>
              <div class="modes" id="modelMirPlane" data-for="mirror" role="group" aria-label="Mirror plane">
                <button class="btn mode" type="button" data-plane="x" aria-pressed="false">X</button>
                <button class="btn mode" type="button" data-plane="y" aria-pressed="false">Y</button>
                <button class="btn mode on" type="button" data-plane="z" aria-pressed="true">Z</button>
                <button class="btn mode" type="button" data-plane="face" aria-pressed="false" data-tip="A picked flat face">Face</button>
              </div>
              <!-- --- end A4 --- -->
              <p class="model-note" id="modelGearMesh" hidden role="status"></p>
              <p class="model-note" id="modelNote" hidden role="status"></p>
              <!-- --- Lessons (I15): what runs learned about the open tool's kind of step, from the library (ui/lessons-note.ts). -->
              <div class="model-lessons" id="modelLessons" aria-label="Seen in practice" hidden></div>
              <!-- --- Split to print: the card's form, drawn by ui/split-print.ts while that card holds the pane. --- -->
              <div class="model-split-print" id="modelSplitPrint" data-card-for="split-print" hidden></div>
              <!-- --- Print transitions: the card's form, drawn by ui/transition-card.ts while that card holds the pane. --- -->
              <div class="model-transition" id="modelTransition" data-card-for="transition" hidden></div>
              <!-- --- Auto ribs: the card's steps and sections, drawn by ui/auto-ribs-card.ts while that card holds the pane. --- -->
              <div class="model-auto-ribs" id="modelAutoRibs" data-card-for="auto-ribs" hidden></div>
              <!-- --- Plugins: the card's list and form, drawn by ui/plugins-panel.ts while that card holds the pane. --- -->
              <div class="model-plugins" id="modelPlugins" data-card-for="plugins" hidden></div>
            </div>
            <div class="model-actions">
              <button class="btn model-actions-lead" id="modelWpPrint" type="button" data-for="workplane" data-tip="Turn the part on the plate so W points up and U runs along X. Undo takes it back">Print with W up</button>
              <button class="btn model-actions-lead" id="modelPartExport" type="button" data-tip="Save the pieces as one STL each, one 3MF, or one STEP file" hidden>Export…</button>
              <button class="btn" id="modelCancel" type="button">Cancel</button>
              <button class="btn primary" id="modelApply" type="button">Apply</button>
            </div>
          </section>
          <!-- --- S2 sketch --- -->
          <div class="sketch-cards" id="sketchCards" hidden></div>
          <!-- --- Organic surfaces S4 (U6): open-sheet notice with one-click Thicken & Cap & Sew to solid. --- -->
          <div class="model-sheet-bar" id="modelSheetBar" role="status" hidden>
            <p class="model-sheet-text" id="modelSheetText">Open sheet — thicken or cap &amp; sew to make a printable solid.</p>
            <div class="model-sheet-actions">
              <label class="model-sheet-thick"><span>Wall</span><input id="modelSheetThickenMm" type="number" step="0.2" min="0.1" max="100" value="2" aria-label="Sheet wall thickness, millimetres"><span>mm</span></label>
              <button class="btn primary" id="modelSheetThickenGo" type="button" data-tip="Thicken this open sheet into a watertight printable solid">Thicken</button>
              <button class="btn" id="modelSheetSewGo" type="button" data-tip="Cap planar open borders and sew this sheet into a watertight solid">Cap &amp; Sew</button>
            </div>
          </div>
          <section class="model-history" id="modelHistory" aria-label="History" hidden>
            <button class="model-history-toggle" id="modelHistoryToggle" type="button" data-pane-head aria-controls="modelHistoryTree" aria-expanded="true"><span>History</span> <span class="model-history-count" id="modelHistoryCount"></span></button>
            <div class="mh-position" id="modelPosition" role="group" aria-label="Position">
              <button class="mh-position-open" id="modelPositionOpen" type="button" data-tip="Where this object sits in model space. Click to open Move."><span class="mh-position-name">Position</span><span class="mh-position-text" id="modelPositionText"></span></button>
              <button class="mh-position-reset" id="modelPositionReset" type="button" aria-label="Reset position" data-tip="Back to where its file put it" hidden></button>
            </div>
            <div class="model-history-tree" id="modelHistoryTree" role="tree" aria-label="Model history"></div>
          </section>
          <!-- --- A6 Parameters, under History as in Onshape. The header folds it. --- -->
          <section class="model-params" id="modelParams" aria-label="Parameters">
            <div class="model-params-head">
              <button class="model-params-toggle" id="modelParamsToggle" type="button" data-pane-head aria-controls="modelParamsMain" aria-expanded="true"><span>Parameters</span> <span class="model-history-count" id="modelParamsCount"></span></button>
              <!-- Shown folded too, so a step out of date is never hidden. -->
              <button class="btn" id="modelParamsRebuild" type="button" hidden>Rebuild</button>
            </div>
            <div class="model-params-main" id="modelParamsMain">
              <div id="modelParamsBody"></div>
              <div class="model-params-bar">
                <button class="btn" id="modelParamsAdd" type="button">Add parameter</button>
              </div>
            </div>
          </section>
          <!-- Stress sits under Parameters. Hidden until the menu opens it. Holds and loads are plate undo, not History. -->
          <section class="model-stress" id="modelStress" aria-label="Stress" hidden>
            <div class="model-params-head">
              <button class="model-params-toggle" id="modelStressToggle" type="button" data-pane-head aria-controls="modelStressMain" aria-expanded="false"><span>Stress</span></button>
            </div>
            <div class="model-params-main" id="modelStressMain" hidden>
              <div class="model-stress-scroll">
              <fieldset class="stress-group stress-step" id="stressHoldStep" data-step="hold">
                <legend><span class="stress-mark" data-step-mark>1</span>Hold</legend>
                <div class="modes" role="group" aria-label="Hold">
                  <button class="btn mode" id="stressHoldFaces" type="button" aria-pressed="false">Faces</button>
                  <button class="btn mode" id="stressBed" type="button" aria-pressed="false">Bed</button>
                </div>
                <p class="stress-note" id="stressBedHint" hidden>The faces that sit on the bed are held. A load that presses the part into the bed bends nothing; to see it bend, hold an end face with Faces.</p>
                <div class="stress-pick-row" id="stressHoldPickRow" hidden>
                  <button class="btn stress-pick" id="stressHoldPick" type="button" aria-pressed="false">Pick faces</button>
                  <ul class="stress-chips" id="stressHoldChips" aria-label="Held faces"></ul>
                </div>
                <p class="stress-note" id="stressHoldHint" hidden>Click faces on the part to hold them. Esc or Pick faces again to finish.</p>
              </fieldset>
              <fieldset class="stress-group stress-step" id="stressLoadStep" data-step="load">
                <legend><span class="stress-mark" data-step-mark>2</span>Load</legend>
                <div class="modes" role="group" aria-label="Load kind">
                  <button class="btn mode" id="stressLoadForce" type="button" aria-pressed="true">Force N</button>
                  <button class="btn mode" id="stressLoadPressure" type="button" aria-pressed="false">Pressure MPa</button>
                </div>
                <label class="stress-inline"><span id="stressForceLabel">Force</span>
                  <span class="stress-unit-field"><input id="stressForce" type="number" step="0.1" value="10" aria-label="Load magnitude" /><span class="stress-unit" id="stressForceUnit">N</span></span>
                </label>
                <div class="stress-pick-row">
                  <button class="btn stress-pick" id="stressLoadPick" type="button" aria-pressed="false">Pick faces</button>
                  <ul class="stress-chips" id="stressLoadChips" aria-label="Loaded faces"></ul>
                </div>
                <p class="stress-note" id="stressLoadHint" hidden>Click the faces the load pushes on. Esc or Pick faces again to finish.</p>
                <div class="stress-axis" role="group" aria-labelledby="stressDirLabel">
                  <span class="stress-axis-label" id="stressDirLabel">Direction (X, Y, Z)</span>
                  <input id="stressDirX" type="number" step="0.1" value="0" aria-label="Direction X" />
                  <input id="stressDirY" type="number" step="0.1" value="0" aria-label="Direction Y" />
                  <input id="stressDirZ" type="number" step="0.1" value="-1" aria-label="Direction Z" />
                </div>
                <p class="stress-note" id="stressDirHint">Or drag the arrow on the part.</p>
              </fieldset>
              <fieldset class="stress-group stress-step" id="stressMaterialStep" data-step="material">
                <legend><span class="stress-mark" data-step-mark>3</span>Material</legend>
                <label>Card <select id="stressCard" aria-label="Material card"></select></label>
                <details class="stress-more" id="stressCardNumbers">
                  <summary>Edit numbers</summary>
                  <div class="stress-grid">
                    <label>E in plane MPa <input id="stressEIn" type="number" step="1" aria-label="E in plane" /></label>
                    <label>E across MPa <input id="stressEZ" type="number" step="1" aria-label="E across layers" /></label>
                    <label>ν <input id="stressNu" type="number" step="0.01" aria-label="Poisson ratio" /></label>
                    <label>Strength in plane MPa <input id="stressSIn" type="number" step="0.1" aria-label="Strength in plane" /></label>
                    <label>Strength across MPa <input id="stressSZ" type="number" step="0.1" aria-label="Strength across layers" /></label>
                    <label>Density g/cm³ <input id="stressDensity" type="number" step="0.01" aria-label="Density" /></label>
                  </div>
                  <button class="btn" id="stressSaveCard" type="button">Save card</button>
                </details>
              </fieldset>
              <fieldset class="stress-group" id="stressTargets" data-stress-local>
                <legend>Targets (optional)</legend>
                <div class="stress-grid stress-grid-2">
                  <label>Min safety factor <input id="stressMinSafety" type="number" min="0" step="0.1" aria-label="Min safety factor" /></label>
                  <label>Max deflection mm <input id="stressMaxDeflection" type="number" min="0" step="0.1" aria-label="Max deflection" /></label>
                </div>
              </fieldset>
              <details class="stress-more" id="stressAdvanced">
                <summary>Advanced</summary>
                <label>Cell size mm <input id="stressEdge" type="number" min="0.2" step="0.1" value="5" aria-label="Cell size" /></label>
                <label class="stress-check"><input id="stressGravity" type="checkbox" /> Gravity</label>
                <label class="stress-check" data-stress-local><input id="stressCheckResolution" type="checkbox" checked /> <span id="stressCheckLabel">Check at a finer cell</span></label>
                <label class="stress-check"><input id="stressPrinter" type="checkbox" checked /> This printer</label>
                <div class="stress-axis" role="group" aria-labelledby="stressBuildLabel">
                  <span class="stress-axis-label" id="stressBuildLabel">Print direction (X, Y, Z)</span>
                  <input id="stressBuildX" type="number" step="0.01" value="0" aria-label="Print direction X" />
                  <input id="stressBuildY" type="number" step="0.01" value="0" aria-label="Print direction Y" />
                  <input id="stressBuildZ" type="number" step="0.01" value="1" aria-label="Print direction Z" />
                </div>
              </details>
              <fieldset class="stress-group" id="stressResult" hidden>
                <legend>Result</legend>
                <label>Colour <select id="stressField" aria-label="Stress field">
                  <option value="vonMises">von Mises</option>
                  <option value="displacement">Displacement</option>
                  <option value="safety">Safety factor</option>
                </select></label>
                <label class="stress-check"><input id="stressDeform" type="checkbox" /> <span id="stressDeformLabel">Deformed shape</span></label>
                <div class="stress-row" id="stressScaleRow" hidden>
                  <label>Scale × <input id="stressScale" type="number" min="0" step="0.1" aria-label="Displacement scale" /></label>
                  <button class="btn" id="stressTrueScale" type="button">True scale</button>
                </div>
                <p class="stress-note" id="stressProbeHint">Click the coloured part to read a value there.</p>
                <p class="stress-note" id="stressCheck" hidden></p>
                <p class="stress-note stress-nothing" id="stressNothing" role="status" hidden></p>
                <div id="stressMargins"></div>
                <p id="stressNote" class="stress-note"></p>
              </fieldset>
              <details class="stress-more" id="stressVariants" data-stress-local>
                <summary>Variants</summary>
                <p class="stress-note">Print time stays off.</p>
                <div class="stress-grid">
                  <label>Load scale <input id="stressVariantScale" type="number" min="0.01" step="0.1" value="1" aria-label="Load scale" /></label>
                  <label>Walls <input id="stressVariantWalls" type="number" min="1" max="12" step="1" aria-label="Variant walls" /></label>
                  <label>Infill <input id="stressVariantInfill" type="number" min="0" max="1" step="0.05" aria-label="Variant infill" /></label>
                </div>
                <label>Pattern
                  <select id="stressVariantPattern" aria-label="Variant pattern">
                    <option value="">As printed</option>
                    <option value="lines">Lines</option>
                    <option value="grid">Grid</option>
                    <option value="gyroid">Gyroid</option>
                    <option value="lightning">Lightning</option>
                  </select>
                </label>
                <button class="btn" id="stressVariantAdd" type="button">Add variant</button>
                <p id="stressVariantList" class="stress-note"></p>
                <button class="btn" id="stressSweep" type="button">Run sweep</button>
                <p id="stressSweepStatus" class="stress-note" role="status"></p>
                <table id="stressSweepTable" class="stress-table" hidden>
                  <thead><tr><th>Variant</th><th>Deflection mm</th><th>Safety</th><th>Met</th><th>Reason</th></tr></thead>
                  <tbody id="stressSweepBody"></tbody>
                </table>
              </details>
              </div>
              <div class="stress-foot">
                <p id="stressStatus" class="stress-status" role="status"></p>
                <div class="progress indeterminate stress-progress" id="stressProgress" hidden><span></span></div>
                <div class="model-params-bar">
                  <button class="btn" id="stressCancel" type="button">Cancel</button>
                  <button class="btn primary" id="stressRun" type="button" aria-describedby="stressStatus">Run</button>
                </div>
              </div>
            </div>
          </section>
        </div>
`;

const BODY = `
          <canvas id="model" aria-label="Solid faces and edges"></canvas>
          <div id="modelEdgeBadges" hidden></div>
          <div id="modelNurbsOverlay" hidden></div>
          <div id="stressLegend" class="stress-legend" hidden>
            <div class="stress-ramp-col">
              <span class="stress-ramp-end" id="stressLegendHigh"></span>
              <span class="stress-ramp" aria-hidden="true"></span>
              <span class="stress-ramp-end" id="stressLegendLow"></span>
            </div>
            <div>
              <p id="stressLegendText"></p>
              <p id="stressLegendSpot" hidden>○ Worst point of each target</p>
            </div>
          </div>
          <div id="stressProbe" class="stress-probe" hidden></div>
          <!-- E3. Over the view only the pick filter, the view cube (drawn in the canvas) and the context bar. -->
          <div class="model-bar" id="modelBar">
            <div class="model-pick" id="modelPick">
              <div class="modes" role="group" aria-label="Pick">
                <button class="btn mode on" id="modelPickFace" type="button" aria-pressed="true" data-tip="Pick faces. Shift-click adds or removes.">Face</button>
                <button class="btn mode" id="modelPickEdge" type="button" aria-pressed="false" data-tip="Pick edges. Shift-click adds or removes.">Edge</button>
              </div>
            </div>
            <div class="model-empty" id="modelEmpty" hidden>
              <p class="model-empty-title" id="modelEmptyTitle">No solid open</p>
              <p class="model-empty-text" id="modelEmptyText">Start a solid from a primitive, or open a STEP file.</p>
              <div class="model-empty-actions">
                <!-- --- Open in Model (docs/plan-skp-import.md, milestone 5): its one home. Disabled with the reason when the selection is not a mesh part. --- -->
                <button class="btn" id="modelEmptyOpenMesh" type="button" data-command="model-open-mesh">Open in Model</button>
                <button class="btn primary" id="modelEmptyNew" type="button">New solid</button>
                <button class="btn" id="modelEmptyOpen" type="button">Open a file</button>
                <!-- --- S2 sketch --- an empty plate sketches on the bed. -->
                <button class="btn" id="modelEmptySketch" type="button">Sketch on the bed</button>
                <!-- --- Plugins: one that builds its own parts runs with nothing open (Ctrl+Alt+L too). --- -->
                <button class="btn" id="modelEmptyPlugins" type="button" data-tip="Run a plugin that builds its own parts. Ctrl+Alt+L">Run a plugin…</button>
              </div>
            </div>
          </div>
`;

const INSPECT = `
        <!-- E3. Inspect: the right dock in Model. -->
        <div class="model-inspect" id="modelInspect" data-model-ui>
          <dl class="model-inspect-kv">
            <dt>Size</dt><dd id="modelInspectSize"></dd>
            <dt>Volume</dt><dd id="modelInspectVolume">—</dd>
            <dt>Build volume</dt><dd id="modelInspectBed">—</dd>
          </dl>
          <h3>Check</h3>
          <p class="model-note" id="modelInspectCheck">Not checked yet.</p>
          <div class="model-inspect-head"><h3>On the plate</h3><button class="btn model-inspect-showall" id="modelInspectShowAll" type="button" hidden>Show all</button></div>
          <div class="model-inspect-objects" id="modelInspectObjects" role="list" aria-label="Objects on the plate"></div>
          <div class="model-inspect-bar"><button class="btn" id="modelInspectAdd" type="button">Add a file</button><button class="btn" id="modelInspectDuplicate" type="button">Duplicate</button></div>
        </div>
`;

const SPLIT_EXPORT = `
  <div id="splitExport" class="sheet" hidden role="dialog" aria-modal="true" aria-labelledby="splitExportTitle">
    <div class="sheet-card split-export-card">
      <h2 id="splitExportTitle">Export the pieces</h2>
      <div class="split-export-formats" role="group" aria-label="Format">
        <button class="split-export-format" type="button" data-format="stl"><span>STL per piece</span><small id="splitExportStl"></small></button>
        <button class="split-export-format" type="button" data-format="3mf"><span>One 3MF</span><small id="splitExport3mf"></small></button>
        <button class="split-export-format" type="button" data-format="step"><span>One STEP</span><small id="splitExportStep"></small></button>
      </div>
      <p class="split-export-note" id="splitExportNote"></p>
      <div class="unsaved-actions"><button class="btn" type="button" data-format="cancel">Cancel</button></div>
    </div>
  </div>
`;

/** Each part, beside the element it sat beside in app/markup.ts. */
const PARTS: readonly [anchor: string, where: InsertPosition, markup: string][] = [
  ["#flyColor", "beforebegin", RAIL],
  ["#left", "afterend", DOCK],
  ["#modelBody", "afterbegin", BODY],
  ["#right", "afterend", INSPECT],
  ["#unsaved", "afterend", SPLIT_EXPORT],
];

/** Writes every Model part once. True when it wrote them, false when they were already there. */
export function mountModelMarkup(): boolean {
  if (document.querySelector("#modelDock")) return false;
  for (const [anchor, where, markup] of PARTS) document.querySelector(anchor)!.insertAdjacentHTML(where, markup);
  return true;
}
