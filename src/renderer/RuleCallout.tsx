import { useKept } from './chatMemory.ts';
import { Markdown } from './Markdown.tsx';

export function RuleCallout({ name, text, keptKey }: { name: string; text: string; keptKey: string }) {
  const [open, setOpen] = useKept(keptKey, false);
  const long = text.length > 600 || text.split('\n').length > 7;
  return (
    <div className="rule-callout" role="note">
      <strong>⚠ Injecting rule: {name}</strong>
      <div className={long && !open ? 'folded' : undefined}>
        <Markdown text={text} />
      </div>
      {long && (
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}
