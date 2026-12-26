# Third-party notices

ISC Deployment Manager is licensed under the MIT License (see LICENSE). It uses the following third-party software.

## In the engine and the web server

Runtime packages are listed with their versions and licences in the bill of materials each release includes
(`sbom.cdx.json`). They are under permissive licences (MIT, BSD, ISC, Apache-2.0). The direct ones are
SailPoint's TypeScript SDK (`sailpoint-api-client`, MIT), `axios` (MIT) and `nodemailer` (MIT-0).

## In the screens

The screens are built with Angular and Angular Material (MIT) and RxJS (Apache-2.0), and use the Material Icons
font by Google (Apache-2.0) through the `material-icons` package. The packages are listed in `sbom-ui.cdx.json`,
and the licence texts of everything built into the screens are in `3rdpartylicenses.txt` beside them
(`/app/public/3rdpartylicenses.txt` in the container image).

## In the container image and the Windows edition

The container image is built on the official Node.js image (Node.js, MIT and others; Alpine Linux packages under
their own licences). The Windows edition includes `node.exe` as published by the Node.js project, with its licence
in `NODE-LICENSE.txt`.

## Names

SailPoint and Identity Security Cloud are trademarks of SailPoint Technologies, Inc. This is a community project; it
is not made, endorsed or supported by SailPoint.
