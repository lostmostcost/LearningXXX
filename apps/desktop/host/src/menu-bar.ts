import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from "electron";
import { menuEntries, type MenuAction, type MenuState } from "./menu-model.ts";

export type { MenuAction, MenuState } from "./menu-model.ts";

/**
 * The menu-bar icon: the app keeps alerting and collecting with no window
 * open. It shows the next deadlines and opens the app, collects now, or quits.
 */

export interface MenuBarOptions {
  icon: string;
  state: () => Promise<MenuState>;
  act: (action: MenuAction) => void;
}

/** The icon and its menu; `refresh` rebuilds the menu from the current state. */
export class MenuBar {
  readonly #o: MenuBarOptions;
  #tray: Tray | undefined;
  #refreshing: Promise<void> | undefined;
  #stale = false;
  constructor(options: MenuBarOptions) { this.#o = options; }

  get shown(): boolean { return !!this.#tray; }

  show(): void {
    if (this.#tray) return;
    const image = nativeImage.createFromPath(this.#o.icon);
    image.setTemplateImage(true);
    this.#tray = new Tray(image);
    this.#tray.setToolTip("YOLO UNIV · 마감 알림과 자료 수집이 계속됩니다");
    this.#apply({ deadlines: [], canSync: false, syncing: false });
    void this.refresh();
  }

  hide(): void { this.#tray?.destroy(); this.#tray = undefined; }

  /** One rebuild at a time, and once more when something changed meanwhile; a failed read keeps the last menu. */
  refresh(): Promise<void> {
    if (!this.#tray) return Promise.resolve();
    this.#stale = true;
    this.#refreshing ??= (async () => {
      while (this.#stale) { this.#stale = false; await this.#o.state().then((s) => this.#apply(s), () => undefined); }
    })().finally(() => { this.#refreshing = undefined; });
    return this.#refreshing;
  }

  #apply(state: MenuState): void {
    if (!this.#tray) return;
    const items: MenuItemConstructorOptions[] = menuEntries(state).map((e) =>
      e.type === "separator" ? { type: "separator" } : e.type === "label" ? { label: e.label, enabled: false } : { label: e.label, enabled: e.enabled, click: () => this.#o.act(e.action) });
    this.#tray.setTitle(state.recording === undefined ? "" : " ● 녹음 중");
    this.#tray.setContextMenu(Menu.buildFromTemplate(items));
  }
}
