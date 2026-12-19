export interface HudEventPayload {
  text?: string;
  open?: boolean;
}

const DEFAULT_TEXT = "hi";
const WINDOW_MARGIN_PX = 24;
const CLOSED_SIZE_PX = 56;
const OPEN_WIDTH_PX = 220;
const LAYOUT_PENDING_CLASS = "layout-pending";

export class MaiaBubble {
  private readonly orb: HTMLButtonElement;
  private readonly bubble: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly onLayoutChange?: () => void;

  constructor(
    orb: HTMLButtonElement,
    bubble: HTMLElement,
    textEl: HTMLElement,
    onLayoutChange?: () => void,
  ) {
    this.orb = orb;
    this.bubble = bubble;
    this.textEl = textEl;
    this.onLayoutChange = onLayoutChange;
    this.textEl.textContent = DEFAULT_TEXT;
    this.render();
  }

  isOpen(): boolean {
    return !this.bubble.hidden;
  }

  setOpen(open: boolean): void {
    this.bubble.hidden = !open;
    this.orb.setAttribute("aria-expanded", String(open));
    this.onLayoutChange?.();
  }

  toggle(): void {
    this.setOpen(!this.isOpen());
  }

  setText(text: string): void {
    this.textEl.textContent = text;
    this.onLayoutChange?.();
  }

  handleEvent(payload: HudEventPayload): void {
    if (typeof payload.text === "string") {
      this.setText(payload.text);
    }
    if (typeof payload.open === "boolean") {
      this.setOpen(payload.open);
    }
  }

  private render(): void {
    this.setOpen(false);
  }
}

function isTauri(): boolean {
  const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
  return Boolean(w.__TAURI_INTERNALS__);
}

async function bindTauriEvents(bubble: MaiaBubble): Promise<void> {
  // Tauri is optional: when running in a plain browser, skip silently.
  if (!isTauri()) {
    return;
  }
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<HudEventPayload>("maia://hud", (event) => {
      bubble.handleEvent(event.payload);
    });
  } catch (err) {
    console.error("MaiaBubble: failed to bind Tauri events", err);
  }
}

/**
 * Applies the native window layout for the current state.
 * Closed: window is exactly the orb (56x56), bottom-right inset WINDOW_MARGIN_PX.
 * Open: window widens to OPEN_WIDTH_PX and its height is measured from the
 * widget (bubble + gap + orb), keeping the orb in the same bottom-right spot.
 * No-op in a plain browser.
 *
 * Note: setPosition and setSize are two separate native calls, so the window
 * is briefly in an intermediate geometry between them. The widget is hidden
 * for that whole window (see syncLayout) so the orb cannot be painted at a
 * displaced location.
 */
async function applyWindowLayout(open: boolean): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    const { getCurrentWindow, currentMonitor } = await import("@tauri-apps/api/window");
    const { LogicalPosition, LogicalSize } = await import("@tauri-apps/api/dpi");
    const monitor = await currentMonitor();
    if (!monitor) {
      return;
    }
    const scale = monitor.scaleFactor || 1;
    // Monitor size is physical pixels; convert to logical.
    const screenWidth = monitor.size.width / scale;
    const screenHeight = monitor.size.height / scale;

    const widget = document.getElementById("widget");
    const measuredHeight = widget ? widget.offsetHeight : CLOSED_SIZE_PX;

    const width = open ? OPEN_WIDTH_PX : CLOSED_SIZE_PX;
    const height = open ? Math.max(CLOSED_SIZE_PX, measuredHeight) : CLOSED_SIZE_PX;
    const x = Math.max(0, screenWidth - width - WINDOW_MARGIN_PX);
    const y = Math.max(0, screenHeight - height - WINDOW_MARGIN_PX);

    const win = getCurrentWindow();
    const size = new LogicalSize(width, height);
    const position = new LogicalPosition(x, y);
    // Grow: move first, then enlarge toward bottom-right. Shrink: shrink first, then move.
    if (open) {
      await win.setPosition(position);
      await win.setSize(size);
    } else {
      await win.setSize(size);
      await win.setPosition(position);
    }
  } catch (err) {
    console.error("MaiaBubble: failed to apply window layout", err);
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function init(): void {
  const orb = document.getElementById("orb");
  const bubbleEl = document.getElementById("bubble");
  const textEl = document.getElementById("bubble-text");
  if (!(orb instanceof HTMLButtonElement) || !bubbleEl || !textEl) {
    return;
  }

  // Serialize layout changes so rapid toggles cannot interleave native resizes.
  let layoutQueue: Promise<void> = Promise.resolve();
  // Number of layout passes requested but not yet finished. The widget stays
  // hidden while this is above zero so no intermediate frame is ever painted.
  let pendingLayouts = 0;

  const syncLayout = (): void => {
    const open = !bubbleEl.hidden;
    // Hide synchronously, before the bubble DOM change can be painted.
    pendingLayouts += 1;
    document.body.classList.add(LAYOUT_PENDING_CLASS);
    layoutQueue = layoutQueue
      .then(() => applyWindowLayout(open))
      .then(async () => {
        // Let the webview paint the final native geometry before revealing.
        await nextFrame();
        await nextFrame();
      })
      .finally(() => {
        pendingLayouts -= 1;
        if (pendingLayouts === 0) {
          document.body.classList.remove(LAYOUT_PENDING_CLASS);
        }
      });
  };

  const bubble = new MaiaBubble(orb, bubbleEl, textEl, syncLayout);

  orb.addEventListener("click", () => {
    bubble.toggle();
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      bubble.setOpen(false);
    }
  });

  // Expose for debugging and for Tauri/backend bindings.
  (window as unknown as { maiaBubble: MaiaBubble }).maiaBubble = bubble;

  void bindTauriEvents(bubble);
  syncLayout();
}

window.addEventListener("DOMContentLoaded", init);
