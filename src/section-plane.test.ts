import { axisNormal, sectionAxis } from "./section-plane.ts";
import { done, eq } from "./test-kit.ts";

eq("axis of a unit normal", sectionAxis([0, 0, 1]), "z");
eq("the opposite normal is the same axis", sectionAxis([0, 0, -1]), "z");
eq("a tilt is custom", sectionAxis([0, 0.2, 0.98]), "custom");
eq("choosing Z from +X points +Z", axisNormal("z", [1, 0, 0]), [0, 0, 1]);
eq("choosing Z again keeps the hidden side", axisNormal("z", [0, 0, -1]), [0, 0, -1]);

done("section-plane: ok");
