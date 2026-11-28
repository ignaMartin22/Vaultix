import Link from "next/link";

/**
 * The eyebrow of a category's `/sell` form: the chosen category and a way back
 * to the picker (06 W-11). While a link is being created the way back hides,
 * so nobody leaves halfway through the operation.
 */
export function CategoryEyebrow({ label, canChange = true }: { label: string; canChange?: boolean }) {
  if (!canChange) return <>{label}</>;
  return (
    <Link
      href="/sell"
      className="-mx-1 inline-flex items-center gap-2 rounded px-1 transition-colors duration-200 hover:text-bone"
    >
      <span aria-hidden="true">←</span>
      <span>
        {label} · <span className="underline decoration-steel/50 underline-offset-4">Cambiar</span>
        <span className="sr-only"> categoría</span>
      </span>
    </Link>
  );
}
