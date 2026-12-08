# OpenSKP

Lime Slice reads SketchUp (`.skp`) files with OpenSKP, by Ahsan Mehmood: https://github.com/iamahsanmehmood/openskp

Lime uses the Rust port (`packages/rust`, crate `openskp` 1.8.0) at commit `fe47a09662e7847621a5752e514fe03f1b692d8a`, the
`v1.8.0` tag. It is compiled into the slicing engine (`lime-slice-core`), which the desktop app, the browser build and
the MCP engine share. Lime calls OpenSKP's reader and its face triangulator, and turns the faces into printable parts
itself. The test fixtures in `crates/lime-slice-core/tests/fixtures/skp/` were written with OpenSKP's own writer (the npm
package `openskp` 1.8.0, a development dependency that is not shipped).

OpenSKP is licensed under the MIT License. Its text is beside this notice (`LICENSE`).

The SketchUp file format was reverse-engineered by the OpenSKP project.

Lime Slice and OpenSKP are not affiliated with or endorsed by Trimble Inc. or SketchUp. SketchUp is a trademark of
Trimble Inc.
