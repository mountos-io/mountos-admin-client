import { regionsOf } from "#lib/core/utils/focus.js";

type Opening = { opener: HTMLElement; regions: HTMLElement[]; below?: Opening; open: boolean };

let openings: Opening[] = [];

function take(el: Element | null | undefined): boolean {
  (el as HTMLElement | null | undefined)?.focus({ preventScroll: true });
  return !!el && document.activeElement === el;
}

// The opener can be disabled or gone at the time of the close. In a dialog that is still open, the
// focus stays in that dialog. When that dialog closed too, its own opener gets the focus.
function giveBack({ opener, regions, below }: Opening) {
  if (take(opener)) return;
  if (below && !below.open) giveBack(below);
  else if (!regions.some(take)) take(document.querySelector("main[tabindex]"));
}

/** Gives the focus back when a dialog closes. The handlers go to the auto focus events of one dialog content. */
export function dialogFocus() {
  let current: Opening | undefined;
  return {
    opened() {
      const opener = (document.activeElement ?? document.body) as HTMLElement;
      const below = openings.at(-1);
      current = { opener, regions: regionsOf(opener), below, open: true };
      openings.push(current);
    },
    closed(e: Event) {
      if (!current) return;
      const opening = current;
      const top = openings.at(-1) === opening;
      current = undefined;
      opening.open = false;
      openings = openings.filter((o) => o !== opening);
      if (e.defaultPrevented) return;
      e.preventDefault();
      // The dialog above has the focus.
      if (top) giveBack(opening);
    },
  };
}
