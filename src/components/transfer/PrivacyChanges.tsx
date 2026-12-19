/**
 * 两种恢复确认共用的变化清单。只展示本机生成的说明，不回显备份内的地址或用户输入。
 * @author ahui
 */
export function PrivacyChanges({ changes }: { changes: string[] }) {
  if (!changes.length) return null;
  return (
    <section
      className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2"
      aria-label="隐私设置变化"
    >
      <strong>恢复后以下设置将发生变化</strong>
      <ul className="mt-1 space-y-1">
        {changes.map((change) => (
          <li key={change}>{change}</li>
        ))}
      </ul>
    </section>
  );
}
