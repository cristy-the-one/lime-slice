/**
 * The Model workspace's markup, written when its module first loads (the Model tab, a Model command, a project with
 * Model steps, or the idle prefetch). Ids are the same as when it sat in app/markup.ts. Each part goes where it sat
 * there: the rail set before the slicer flyouts, the dock beside Settings, the view in the stage's empty Model frame,
 * Inspect beside Results, the export sheet after the unsaved-changes sheet.
 */
import { toolCard } from "../../ui/model-cards.ts";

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
                <p class="menu-head" role="presentation">Shape</p>
                <button class="model-tool" type="button" role="menuitem" data-tool="pocket">Pocket</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="boss">Boss</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="texture">Texture</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="array">Array</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="ribs">Ribs</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="text">Text</button>
                <p class="menu-head" role="presentation">Surface</p>
                <button class="model-tool" type="button" role="menuitem" data-tool="patch">Patch</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="blend">Blend</button>
                <button class="model-tool" type="button" role="menuitem" data-tool="sculpt">NURBS</button>
                <!-- Each of these opens a card of its own. -->
                <p class="menu-head" role="presentation">Reuse</p>
                <button id="modelMenuParameters" type="button" role="menuitem" data-tip="Open Parameters. Ctrl+Alt+P also opens them when the dock is closed.">Parameters</button>
                <button id="modelMenuPlugins" type="button" role="menuitem" data-tip="Run a plugin from your library on this part or as a new one. Ctrl+Alt+L">Plugins…</button>
                <p class="menu-head" role="presentation">Strength</p>
                <button id="modelMenuAutoRibs" type="button" role="menuitem" data-tip="Click a wall, Run, Apply: ribs where the wall bends, and no more than it needs. One History step.">Auto ribs…</button>
                <button id="modelMenuStress" type="button" role="menuitem" data-tip="Hold, load, and solve for stress. The solid is not edited.">Stress…</button>
                <p class="menu-head" role="presentation">For printing</p>
                <button id="modelMenuSplitPrint" type="button" role="menuitem" data-tip="Cut a part too large for the printer into pieces that fit, each an object on the plate.">Split to print…</button>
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
              ${toolCard()}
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
              <!-- What a drag of a face does: the one that is lit, on every face. -->
              <div class="modes" id="modelFaceDrag" role="group" aria-label="A drag of a face does">
                <button class="btn mode" id="modelFacePull" type="button" data-face-drag="pull" aria-pressed="false" data-tip="A drag of a face pulls it out or pushes it in.">Pull</button>
                <button class="btn mode" id="modelFaceTurn" type="button" data-face-drag="turn" aria-pressed="false" data-tip="A drag of a flat face turns it. The side you drag goes, the marked one across from it stays.">Turn</button>
                <button class="btn mode" id="modelFaceMove" type="button" data-face-drag="move" aria-pressed="false" data-tip="A drag of any face of a hole, a pocket or a boss moves the whole of it over the part.">Move</button>
              </div>
              <!-- What a drag of an edge does: the one that is lit, on every edge. -->
              <div class="modes" id="modelEdgeDrag" role="group" aria-label="A drag of an edge does" hidden>
                <button class="btn mode" id="modelEdgeMove" type="button" data-edge-drag="move" aria-pressed="false" data-tip="A drag of an edge moves it. The faces beside it tilt.">Move</button>
                <button class="btn mode" id="modelEdgeTilt" type="button" data-edge-drag="tilt" aria-pressed="false" data-tip="A drag of an edge takes its nearer end along. The other end stays, and the faces beside it stay flat.">Tilt</button>
                <button class="btn mode" id="modelEdgeFillet" type="button" data-edge-drag="fillet" aria-pressed="false" data-tip="A drag of an edge rounds it. The farther you pull, the larger the radius.">Fillet</button>
                <button class="btn mode" id="modelEdgeChamfer" type="button" data-edge-drag="chamfer" aria-pressed="false" data-tip="A drag of an edge bevels it. The farther you pull, the wider the chamfer.">Chamfer</button>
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
