# Kompany: license and additional terms

Copyright (C) 2026 Sossio Giallaurito, Alessandro Magri and the Kompany contributors.

The code imported from ai-company (`app/`, `web/`, `desktop/`) is the work of Alessandro Magri,
released under this license with his permission.

Kompany is free software: you can redistribute it and/or modify it under the terms of
the GNU Affero General Public License as published by the Free Software Foundation,
either version 3 of the License, or (at your option) any later version. The full text
is in [`LICENSE`](LICENSE).

Kompany is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY;
without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR
PURPOSE. See the GNU Affero General Public License for more details.

## Additional terms (section 7 of the GNU AGPL v3)

The following additional terms apply to Kompany and to every work based on it, as
permitted by section 7(b) and 7(c) of the GNU Affero General Public License version 3.

1. **Attribution.** Every copy of Kompany or of a work based on it, whether you convey
   it or let users interact with it remotely through a computer network, must preserve
   this attribution notice:

   > Based on Kompany — https://github.com/sossiogll/agent-kompany

   The notice must appear:

   - in the main documentation of the source code (such as its README); and
   - in the Appropriate Legal Notices that its user interface displays (section 5(d)).
     It must be on a page reachable from the interface's main navigation, such as an
     "About" page, in text no less legible than the content around it.

2. **No concealment.** You may not remove, obscure, shrink, or make inaccessible the
   attribution notice, nor make it visible only to some users of an interface that
   everyone else can use.

3. **Modified versions.** A modified version must be marked as different from the
   original (section 7(c)). It must not be presented as Kompany itself, nor as endorsed
   by the Kompany project. The attribution notice above is how it credits Kompany.

4. **Source for network users.** As section 13 of the license requires, a modified
   version that users interact with through a network must offer them its corresponding
   source. The "About" page carrying the attribution is the natural place for that
   link.

## Third-party files

`core/src/kompany/kagent/agent_identity.proto` comes from kagent v1.0.2 and is used under the Apache License 2.0
([LICENSE](https://github.com/kagent-dev/kagent/blob/v1.0.2/LICENSE)); `agent_identity_pb2.py` is generated from it.

## The bridge (`bridge/`)

`bridge/` is licensed under the GNU Lesser General Public License, version 3 or (at your option) any later version
([`bridge/COPYING.LESSER`](bridge/COPYING.LESSER), which refers to [`bridge/COPYING`](bridge/COPYING)). It is **not**
under the additional terms of the AGPL above. *Why:* the bridge is the part of the extension contract that an extension
copies into its own image, and whoever writes an extension must be free to choose its license; the AGPL's terms would
reach every extension that ships the bridge. Changes to the bridge itself stay under the LGPL.
