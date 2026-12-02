# Third-party notices

The MIT license in LICENSE covers the Staatus contributors' software and documentation. These components retain their upstream notices.

| Component | Source and license | Included use |
| --- | --- | --- |
| United Kingdom and Estonia flags | [flag-icons](https://github.com/lipis/flag-icons), MIT, Panayiotis Lipiridis. See `public/flags/LICENSE`. | Two unmodified local SVGs used by the language selector. |
| Phosphor icons | [Phosphor Icons for React](https://github.com/phosphor-icons/react), MIT. See `public/licenses/Phosphor-MIT.txt`. | The React icon dependency supplies interface symbols. |

Optional error reporting uses the MIT-licensed Sentry Core, Node and Edge SDKs. Set `SENTRY_DSN` to enable it.

The Staatus wordmark, app icons and sample schedule illustrations are first-party. The schedule illustrations use fictional data. Application source is distributed separately from npm packages. Each installed package retains its own license. `package-lock.json` pins the package, version and integrity of public npm tarballs, including packages bundled inside pinned parents. `npm run notices` collects installed upstream license and notice files for use when redistributing a built application. The app and worker images include that collection under `/app/public/licenses`. When redistributing binaries, also fulfill the applicable upstream terms. For example, Sharp includes libvips and other native libraries covered by LGPL terms. The [LGPL text](public/licenses/LGPL-3.txt) incorporates the [GPL text](public/licenses/GPL-3.txt). The generated notices identify the libraries in the installed Sharp package and its upstream source links. Keep their respective notices and provide corresponding source or other materials when the applicable license requires them.
