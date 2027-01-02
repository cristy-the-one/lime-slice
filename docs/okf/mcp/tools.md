---
type: Catalog
title: Tool catalog
description: The MCP server lists four tools by default and reaches all others through guide and call. They are core tools and named groups.
tags: [mcp, tools]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: schema
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/schema.ts
    title: mcp/schema.ts
  - id: groups
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/groups.ts
    title: mcp/groups.ts
  - id: catalog
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/catalog.ts
    title: mcp/catalog.ts
  - id: doc
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/mcp-server.md
    title: docs/mcp-server.md
---

# How the list works

By default the server lists `guide`, `call`, `plan_run`, `session_info`. `guide` finds and explains any tool, `call` runs one, and `plan_run` runs several in order, with later steps using earlier results.[^groups] [^catalog] `LIME_MCP_TOOLS=core` starts with the core tools listed, and `LIME_MCP_TOOLS=all` or `LIME_MCP_TOOL_GROUPS=0` lists every tool. A direct call to a tool in a closed group opens the group.[^groups]

Parameters, refusals, and examples are in each tool's schema and in `guide`; they are not copied here.[^schema] See also `docs/mcp-server.md`.[^doc]

No tool sends to a printer. See [GUI and MCP parity](gui-parity.md).

# Core tools

`session_info`, `guide`, `call`, `project_open`, `project_create`, `project_save`, `app_open`, `mesh_import`, `file_inspect`, `plate_list`, `plate_undo`, `plate_redo`, `object_select`, `object_place`, `orient_compare`, `object_remove`, `machine_list`, `machine_select`, `settings_schema`, `settings_set`, `settings_apply`, `slice_start`, `slice_wait`, `slice_cancel`, `gcode_summary`, `gcode_export`, `export`, `export_3mf`, `mesh_stats`, `model_place`, `assembly_link`, `plugin`, `model_export_step`, `pose_animate`, `pose_spin`, `pose_export`, `motion_run`, `render_view`, `plan_run`, `tools_enable`.[^schema]

# Groups

| Group | Tools |
| --- | --- |
| model | `solid_new`, `model_describe`, `faces_find`, `edges_find`, `workplane_set`, `workplane_print_up`, `assembly_merge`, `model_probe`, `surface_at`, `section`, `model_check`, `model_apply`, `model_apply_batch`, `model_build`, `recipe_run`, `nugget`, `model_define`, `model_anchors`, `model_params`, `model_history`, `model_goto`, `model_undo`, `model_redo`, `model_edit`, `model_rename`, `model_drop`, `model_open_mesh`, `model_commit`, `measure`, `model_mass` |
| paint | `paint_supports`, `paint_seam`, `reinforce_add`, `paint_list`, `paint_clear` |
| supports | `support_trees`, `support_edit` |
| plate | `session_open`, `session_close`, `tandem_pull`, `object_duplicate`, `plate_arrange`, `object_split_shells`, `mesh_close_holes`, `plate_print_order`, `range_add`, `modifier_add`, `overrides_list`, `override_remove` |
| layers | `layer_summary`, `layer_detail`, `layer_paths`, `layer_image`, `gcode_read`, `layer_action_set`, `layer_actions_list`, `layer_action_remove` |
| calibration | `calibration_tower`, `calibration_apply`, `blend_compare`, `blend_apply` |
| machines | `machine_load`, `machine_get`, `machine_set`, `machine_save`, `profile_save` |
| stress | `sim_setup`, `sim_run`, `sim_field`, `sim_sweep`, `sim_cancel`, `ribs_plan`, `ribs_apply` |

Group membership is `TOOL_GROUPS`.[^groups]

[^schema]: mcp/schema.ts
[^groups]: mcp/groups.ts
[^catalog]: mcp/catalog.ts
[^doc]: docs/mcp-server.md
