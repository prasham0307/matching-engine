const BLOB = 'https://github.com/prasham0307/matching-engine/blob/main/';

// "Code:" followed by links to the source files a panel is built on.
export function CodeLinks({ files }: { files: string[] }) {
  return (
    <span className="code-links">
      <span>Code:</span>
      {files.map((f) => (
        <a key={f} href={BLOB + f} target="_blank" rel="noreferrer" title={`${f} on GitHub`}>
          {f.slice(f.lastIndexOf('/') + 1)}
        </a>
      ))}
    </span>
  );
}
