/** Where new sessions work unless the message box says otherwise; set during setup and in Settings. */
export function WorkplaceChoice({ value, onChange }: { value: boolean; onChange: (isolated: boolean) => void }) {
  return (
    <>
      <label>
        New sessions work in
        <select value={value ? 'copy' : 'folder'} onChange={event => onChange(event.target.value === 'copy')}>
          <option value="folder">Project folder</option>
          <option value="copy">Isolated copy</option>
        </select>
      </label>
      {value ? (
        <>
          <p className="faint">Each session works in its own copy. The project folder changes only when you finalize the result. Needs Git 2.38 or later.</p>
          <ul className="isolation-limits" aria-label="Limits of isolated copies">
            <li>Git-ignored files and submodule contents are not copied.</li>
            <li>Large projects take more time and disk space.</li>
            <li>It is not a sandbox: agents can still push or change the original folder.</li>
          </ul>
        </>
      ) : (
        <p className="faint">Agents change your project files directly.</p>
      )}
    </>
  );
}
