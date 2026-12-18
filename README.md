# mynaMap

A private, single-owner map journal for discoveries around the USM main campus. Place a pin, add a dated note and optional photo, then revisit entries on the map or in the category list. The MVP has no database, public journal, or shared accounts.

## Architecture

- [#1](https://github.com/JavanMyna/mynaMap/issues/1)–[#3](https://github.com/JavanMyna/mynaMap/issues/3) define the scope, Vite/TypeScript app, and versioned data model.
- [#4](https://github.com/JavanMyna/mynaMap/issues/4)–[#6](https://github.com/JavanMyna/mynaMap/issues/6) build on that model with Leaflet, a mobile editor, local drafts, and canvas-based JPEG processing.
- [#7](https://github.com/JavanMyna/mynaMap/issues/7) and [#8](https://github.com/JavanMyna/mynaMap/issues/8) put Cloudflare Access and a Worker in front of the app, API, and direct assets. The Worker reads from and commits to a separate private GitHub repository.
- [#9](https://github.com/JavanMyna/mynaMap/issues/9) connects the editor to that API. [#10](https://github.com/JavanMyna/mynaMap/issues/10) tracks the private release audit. [#11](https://github.com/JavanMyna/mynaMap/issues/11) is post-MVP.

The browser sends same-origin requests. The Worker checks the signed Access token's issuer, audience, expiration, and owner email before serving assets or contacting GitHub. Writes also require the configured origin and a JSON request. The Worker creates the journal blob, optional photo blob, tree, and commit, then advances the branch with a non-force ref update. A stale revision or competing ref update returns a conflict. The last 100 successful operation IDs and payload hashes let a client safely retry an unchanged request after a lost response.

The app reads directly from the private content branch on load and on **Refresh**. Changes require no redeploy. A reported save follows confirmation of the GitHub ref update or a matching prior receipt.

## Local development

Use Node 24.

```sh
npm ci
npm run dev
npm run lint
npm run typecheck
npm test
npm run build
npx wrangler deploy --dry-run
```

The Vite dev server uses bundled synthetic entries and browser-local demo data. It makes no GitHub writes and needs no secrets. The production build removes the demo adapter and fixtures. CI runs lint, typecheck, the model and Worker tests, and the frontend build. Worker tests use locally signed Access JWTs, synthetic JPEGs and a mocked GitHub API.

## Browser-local journal (no account or Worker required)

If Cloudflare returns “Route unavailable” or the protected API is not configured, use the separate local-journal mode instead. This is not a fallback that weakens cloud authentication.

```sh
npm ci
npm run dev:local
```

For a static build, run `npm run build:local` and then `npm run preview:local`. The build output is `dist-local/`; a static host can serve that directory at an HTTPS origin. Do not deploy it over the protected cloud deployment by accident. Do not use `file://` or a non-localhost HTTP origin.

- Starts with an empty journal, not the synthetic demo. Add, edit, delete, filter, pick pins manually and attach processed photos without a GitHub token or backend.
- Data and drafts are stored only in the current browser profile and origin, separately from the developer demo and cloud mode. Clearing site data, private browsing or changing domains can lose or isolate the journal. No cross-device sync or cloud backup is provided.
- Browser storage quotas limit photo capacity. A failed write leaves the previous journal intact; the editor retains the draft.
- Use a private browser profile; do not record sensitive personal details or private locations. The map still needs an internet connection for OpenStreetMap tiles; the tile service sees the viewed tile coordinates, as described below.
- The standard `npm run build` and `npm run deploy` still produce the authenticated cloud application. Its Access requirements and private storage are unchanged.

## Private deployment

1. Create a **separate private** GitHub repository for the journal and initialize its content branch with a commit such as a README. Create a fine-grained GitHub token for that repository only, with **Contents: Read and write** and the automatically granted metadata permission. Keep the repository private and restrict collaborators. Treat its branch as application-managed.
2. Use a custom HTTPS hostname on a Cloudflare-managed zone. In Cloudflare Zero Trust, create a self-hosted Access application covering that entire hostname. Add an Allow policy for the exact owner email and review the policy list for bypass rules. Use the application's audience value.
3. Configure the Worker bindings through Cloudflare or Wrangler, keeping local values in ignored files. Set `APP_ORIGIN` to the exact HTTPS origin without a trailing slash, `ACCESS_ISSUER` to the team origin such as `https://example.cloudflareaccess.com`, `ACCESS_AUDIENCE` to the Access audience, `OWNER_EMAIL` to the exact owner email, and `CONTENT_REPO` to `owner/private-repo`. Set `CONTENT_BRANCH` if it differs from `main`. Store `GITHUB_TOKEN` as a Worker secret. Never put it in a `VITE_*` variable or browser storage.
4. Run `npm run deploy` with the configured bindings and bind the custom domain. Keep `workers_dev` and `preview_urls` disabled. The asset binding runs the Worker first, and the Worker rejects requests on origins other than `APP_ORIGIN`. Review any alternate routes, custom domains, or preview services before releasing.
5. Complete the release checks below with synthetic entries before storing private journal content.

The map uses standard OpenStreetMap tiles with visible attribution and an origin-only referrer. The tile service sees the origin, IP address and viewed tile coordinates. Review its [tile policy](https://operations.osmfoundation.org/policies/tiles/) before deployment, including attribution, normal browser caching, and no bulk download or prefetch. The app sends no journal text, photos, or GPS records to the tile service. Verify [Workers CPU and subrequest limits](https://developers.cloudflare.com/workers/platform/limits/) and [GitHub API quotas](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) for the actual account. Each operation makes several GitHub requests. Full JPEG validation can exceed the Workers Free CPU allowance on larger photos. Check representative uploads and use a plan with sufficient CPU.

## Data and recovery

- `journal.json` is a versioned JSON index wrapping the journal and recent write receipts. The journal holds stable UUIDs for places and entries, with GeoJSON Point coordinates in longitude/latitude order. Several entries can reference one place. The editor creates one place per new entry. Moving a shared place requires a separate migration.
- `photos/<entry UUID>.jpg` holds at most one JPEG per entry. Browser processing caps it at 1,600 pixels on the longest side and 750 KB. The Worker rejects invalid JPEGs and ancillary metadata. Browser and OS codec support varies, especially for HEIC. The 1 MB index limit keeps reads within GitHub's inline Contents API response size.
- Before changing the schema, back up the private repo and test a migration on a separate private branch. Keep place and entry IDs stable, preserve valid photo references, and update the version and validator together. Unsupported versions fail closed.
- For backups, use a private mirror or encrypted copy of the repository and test recovery with a synthetic entry. To roll back an unwanted change, use a normal Git revert commit on the content branch, restoring the index and photos together. Avoid force-pushes, which invalidate revision assumptions. Rotate or revoke the GitHub token in GitHub and update the Worker secret if it expires or is exposed.
- Delete removes the entry and photo from the current branch state. Git history, backups and existing clones can retain both. A local draft, including its processed photo, stays in browser storage until discarded or confirmed saved. Avoid shared browser profiles. The MVP keeps one draft per browser profile. Drafts do not sync, and browser storage can be cleared or run out of space.
- After a failed save, retry the unchanged draft first. If the journal changed, refresh and compare the draft with the saved entry before choosing to use the latest revision. A stale save or delete never silently replaces another device's changes.

## v0.1.0 release checks

Use synthetic entries on desktop and a physical phone. Verify successful owner sign-in and denial for signed-out and non-owner sessions. Check the app root, a direct built asset, the journal API, a direct photo URL, and any default, preview, or alternate hostname. Verify camera/gallery upload, GPS denied with manual pin fallback, JPEG metadata removal, save/edit/delete visibility after refresh on a second device, and interrupted or competing saves. Inspect a private GitHub commit for matching index and photo changes. Exercise recovery from a synthetic delete and confirm the tile policy and hosting limits for the deployment. Keep the release private and wait for this audit before storing real entries.
