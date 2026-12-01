# Open CASCADE Technology

Lime Slice ships Open CASCADE Technology 8.0.2 as shared libraries so a STEP solid can be edited. The slicer does not link these libraries. The modeling crate loads them when `OCCT_ROOT` is set at build time, and the desktop shell does not load them until Model mode is switched on.

Open CASCADE Technology is licensed under the GNU Lesser General Public License version 2.1, with the Open CASCADE exception 1.0. Both texts are beside this notice (`LICENSE_LGPL_21.txt`, `OCCT_LGPL_EXCEPTION.txt`).

The header files used by `crates/lime-model/cpp/bridge.cpp` are part of that library. The exception allows the object code that incorporates that header material to be distributed under other terms, provided this notice is given. The rest of Lime Slice remains MIT. Changes to Open CASCADE Technology itself stay under the LGPL.

This build changes one line of the Open CASCADE sources. `tools/occt/install.py` patches `src/ModelingAlgorithms/TKGeomAlgo/GeomFill/GeomFill_GuideTrihedronAC.cxx` (Open CASCADE issue 1681): `GeomFill_GuideTrihedronAC::D2` used `TN.SquareMagnitude()` where the other trihedrons use the derivative's square magnitude, so an auxiliary-spine sweep missed a straight section. The patched line is `double TN2 = DTN.SquareMagnitude();`.

The shared libraries are replaceable. On Linux they are loaded by soname with rpath `$ORIGIN`. On macOS the install names are `@rpath`. On Windows they are DLLs. A user may substitute an interface-compatible build of the same toolkits.

## Source offer

The source of the libraries is the official archive for tag `V8_0_2`:

https://github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/V8_0_2.tar.gz

SHA-256: `4b3ecaa559cd4f772a8a763668ca692bf79a36b05c41e8871139eb8d4625de9c`

The commands that compile it are `tools/occt/install.py` in the Lime Slice repository, at the commit that produced the installer. For at least three years after a release that includes these libraries, that source archive and that script will be made available on request through the Lime Slice project repository.

## Unicode License V3

Open CASCADE 8.0.2 ships this notice in `src/FoundationClasses/TKernel/NCollection/NCollection_UtfIterator.lxx`. Portions of that file are derived from Unicode, Inc. ConvertUTF code. The notice applies to those portions:

```
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright 1991-2026 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```
