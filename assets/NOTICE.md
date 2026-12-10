# Third-party notice

This plugin integrates with [Dora SSR](https://github.com/IppClub/Dora-SSR), an
open-source game engine by the IppClub project and contributors.

The plugin does not contain or redistribute Dora SSR, its executable, or its
Web runtime. At build time it asks the local Dora service for an official
HTTP export, including Dora's own licenses and third-party notices. The
plugin includes original summaries linking to Dora's documentation; API
documentation is read through the local Dora service.

Dora SSR is distributed under its own license. See the Dora installation for
`LICENSE-Dora.txt`, `LICENSES.3rdparty.md` and `NOTICE.txt`.

The bundled ZIP reader uses yauzl 3.4.0 and pend 1.2.0 under the MIT license.
Their notices are in `native/vendor/LICENSE-zip.txt`.
