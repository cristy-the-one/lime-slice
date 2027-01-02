---
type: Reference
title: Profiles
description: Print settings, the machine library, and named settings profiles are separate things.
tags: [settings, profiles]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: preset
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/presets.ts
    title: src/presets.ts
  - id: schema
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/settings-schema.ts
    title: src/ui/settings-schema.ts
  - id: machines
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/machine-library.ts
    title: src/ui/machine-library.ts
  - id: named
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/settings-profiles.ts
    title: src/ui/settings-profiles.ts
  - id: prefs
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/prefs.ts
    title: src/prefs.ts
---

# Stores

| What | Holds |
| --- | --- |
| Machine library | Printers, filaments, the selection, and the nozzle. Start and end G-code and the printer host stay here, not in the slice request.[^machines] |
| Settings profiles | A name, a `PresetSettings` object, and a settings level. Exported as `*.limeprofile.json`.[^named] |
| The project | The plate's settings, per-object overrides, and [parameters](../modeler/parameters.md). |

All saved preferences of the app go through `src/prefs.ts`.[^prefs]

# Print settings

`DEFAULT_PRESET` is the Speed strategy, 0.2 mm layers, a skirt, and supports off. A value of `null` on the support gap fields means Auto, and the engine keeps its own.[^preset]

`src/ui/settings-schema.ts` is the one table of settings controls: the panel, search, level filter, and modified dots read it. Its strategy rows are Speed, Efficiency, Toughness, By layer, and By region.[^schema] See [FDM machines](../printers/fdm.md).

[^preset]: src/presets.ts
[^schema]: src/ui/settings-schema.ts
[^machines]: src/ui/machine-library.ts
[^named]: src/ui/settings-profiles.ts
[^prefs]: src/prefs.ts
