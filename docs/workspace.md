# Workspace

In Missions, select a project and session and open **Workspace**. Check the folder shown at the top. An isolated session uses its own working copy; a shared session uses the project folder. Once an isolated copy is gone, send another message to create a copy before using Workspace again.

## Live preview

On the desktop, enter the development command for a trusted project and choose **Start preview**. For example, a Vite project with a `dev` script can use:

```sh
npm run dev -- --host {host} --port {port}
```

Install dependencies in the selected folder first. Arkride runs the command in the local shell, substitutes `127.0.0.1` and an assigned port, and also sets `HOST`, `PORT` and `BROWSER=none`. Use a foreground HTTP server that honors these settings. Commands run with your permissions, not in a sandbox. Don’t bind to all network interfaces or start a detached server.

Each session can run one preview. The panel shows the latest output. **Open in browser** becomes available when the assigned address answers HTTP requests. It opens only that address in the system browser, not a link from server output. If the state stays at Starting, check the output for a different address or a missing dependency. Choose **Stop preview** before changing commands or taking a checkpoint. Switching tabs or closing Missions leaves the preview running. Removing the session or its copy, or quitting Arkride, stops managed previews.

In an approved Chrome or Edge profile, choose **Request preview** in Missions → Workspace. Orbit can also request a preview when Orbit access is enabled. Both use the command above; neither can supply its own shell command. Confirm the requesting client, folder and command in Arkride’s native desktop prompt. Cancel is the default. If your project needs another command, start it directly on the desktop.

The browser panel can inspect the output, stop the server and open a ready preview in a new tab in that profile. Approving an Orbit preview also lets paired devices read static resources from that port while the preview runs. Don’t expose sensitive content. NAS clients can use checkpoints but cannot start or view a desktop preview.

## Checkpoints

1. Wait for the workspace to be idle, enter a name and choose **Save checkpoint**. Checkpoints are local to the session and working folder. They persist in Arkride’s data directory, not the Git history. They may include secrets from non-ignored files; keep that directory private.
2. After making changes, choose **Compare**. The list shows paths, current and saved sizes and the action restore would take. **Remove** deletes a new file, **Recreate** brings back a deleted file, and **Replace** writes the saved version.
3. Select files and choose **Restore selected**, or choose **Restore all**. Review the selection and confirm. If files changed after comparison, compare again. Avoid editing the folder from other programs during restore.
4. To undo, compare the automatic **Before restoring …** checkpoint and restore from it. A restore writes one file at a time. If interrupted, the recovery checkpoint remains available.

Snapshots record regular files and permissions, including binary files and non-ignored untracked files. They leave staging, commits and branches alone. Git must be installed. Plain folders use Git ignore rules and also exclude `node_modules`, `.venv`, `venv` and `__pycache__`. Empty directories aren’t recorded. Links, nested repositories, special files and file/directory collisions can block a checkpoint or restore. Ignored files are not overwritten. Each file must fit within 64 MiB and the full snapshot within 512 MiB. Identical file contents share storage within a session folder; checkpoints aren’t automatically expired.
