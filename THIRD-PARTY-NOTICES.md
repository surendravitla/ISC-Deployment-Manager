# Third-party notices

ISC Deployment Manager is released under the MIT License (see [LICENSE](LICENSE)).

## SailPoint UI Development Kit

The Deployments screens are an add-on for the SailPoint UI Development Kit
(https://github.com/sailpoint-oss/ui-development-kit). This repository does not contain the kit. It contains a
patch (`app/uidk-deployments.patch`) that adds the Deployments screens to a copy of the kit, which the build
scripts download from the kit's own repository. A patch necessarily quotes a few lines of the files it changes.

The kit's README states: "Distributed under the MIT License. See `LICENSE.txt` for more information." The kit is
the work of SailPoint Technologies and its contributors. A packaged build of this project (the desktop app or a
container image) contains the kit and is distributed under the same MIT terms, with this notice.

"SailPoint" and the SailPoint logo are trademarks of SailPoint Technologies, Inc. This project is a community
project and is not a SailPoint product.

## Other packages

The engine's own dependencies and their licences are listed in the bill of materials that every release
includes (`sbom.cdx.json`). A packaged desktop build also carries the kit's own list of third-party licences.

## Node.js

The signed edition for Windows (`ISC-Deployment-Manager-windows-signed.zip`) includes `node.exe` from
https://nodejs.org, unchanged, with its licence as `NODE-LICENSE.txt`. Node.js is distributed under the MIT
License; that file lists the licences of the parts it includes.
