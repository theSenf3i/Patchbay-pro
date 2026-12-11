interface DiffViewerProps {
  patch: string;
  maxHeightClass?: string;
}

export function DiffViewer({ patch, maxHeightClass = "max-h-56" }: DiffViewerProps) {
  const lines = patch.split(/\r?\n/);
  return (
    <pre
      className={`font-mono-code text-[11px] leading-4 bg-[#0b0d11] border border-[#262d3a] rounded p-2 overflow-auto ${maxHeightClass}`}
    >
      {lines.map((line, idx) => {
        let cls = "text-[#c9d1d9]";
        if (line.startsWith("+") && !line.startsWith("+++")) {
          cls = "text-[#34d399] bg-[#34d399]/10 block";
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          cls = "text-[#fb7185] bg-[#fb7185]/10 block";
        } else if (line.startsWith("@@")) {
          cls = "text-[#38bdf8] block";
        } else if (line.startsWith("---") || line.startsWith("+++")) {
          cls = "text-[#8b949e] block";
        } else {
          cls = "text-[#c9d1d9] block";
        }
        return (
          <span key={idx} className={cls}>
            {line || " "}
          </span>
        );
      })}
    </pre>
  );
}
