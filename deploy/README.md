# Deploying

Tension is a static site: `dist/` after `npm run build`. Any host that serves files over HTTPS will do; the camera works on secure origins only.

## Steps

1. **Name the addresses** in [`site.config.json`](../site.config.json):

   ```json
   {
     "repo": "https://github.com/you/tension",
     "site": "https://tension.example.com"
   }
   ```

   `site` makes the share image and canonical link absolute, which link previews need. `repo` adds the Source link and the companion's download link to the page.

2. **Build and upload** over SSH:

   ```bash
   deploy/deploy.sh user@host /path/to/document/root [ssh port]
   DEPLOY_SSH_KEY=~/.ssh/my_key deploy/deploy.sh ...   # with a specific key
   ```

   The script:
   - fetches the hand model if it is missing;
   - runs the tests and builds;
   - adds [`.htaccess`](.htaccess);
   - streams `dist/` to the host;
   - checks that the page, the share image, the bridge, the model and its WebAssembly runtime answer with the right types.

3. **Check it in a browser:**
   - the camera starts;
   - `?debug` shows the tracking path;
   - a share-preview tool shows the image.

## Other hosts

[`.htaccess`](.htaccess) covers Apache and LiteSpeed. On other servers, set the equivalents:

- **Types:** `.wasm` as `application/wasm`.
- **HTTPS:** redirect to it.
- **Caching:** files with a content hash in their name (`-` plus 8 characters before the extension) cached for a year; everything else revalidated.
- **Permissions:** `Permissions-Policy: camera=(self)`.

## After the first deploy

- **Images:** `node tools/capture-media.mjs https://tension.example.com` re-renders the documentation images and the share image from the live site.
- **Companion:** a page from a public address needs to be named when the companion starts. The Desktop act shows the full command.
