Other UI Development Kit components to include with Deployments.

Put each component's folder here (for example kit-addons\my-component\), with its add-to-kit.mjs
at the top of that folder. Whenever the launcher resets and rebuilds the kit (first run or -Rebuild),
it applies the Deployments patch, then runs "node add-to-kit.mjs <kit folder>" for each component here,
then builds. Folders elsewhere can be listed in the KIT_ADDONS environment variable instead
(separated by ; on Windows, : on macOS and Linux).
