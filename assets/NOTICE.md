# Third-party notice

This plugin integrates with [Dora SSR](https://github.com/IppClub/Dora-SSR), an
open-source game engine by the IppClub project and contributors.

The plugin does not contain or redistribute Dora SSR, its executable, or its
Web runtime. At build time it reads the Web player from the Dora installation
on this computer (`www/web-player`) and copies the files that installation
declares, including Dora's own license and third-party notices, into the Web
build. Dora's documentation is read through the local Dora service; no
documentation content is bundled here.

Dora SSR is distributed under its own license. See the Dora installation for
`LICENSE-Dora.txt`, `LICENSES.3rdparty.md` and `NOTICE.txt`.
