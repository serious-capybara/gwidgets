import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import {CHILD_ADDED} from './compatibility.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { MonitorGroup as WorkspaceAnimationMonitorGroup } from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

const ZeroSizeClone = GObject.registerClass(
class ZeroSizeClone extends Clutter.Clone {
  vfunc_get_preferred_width() {
    return [0, 0];
  }

  vfunc_get_preferred_height() {
    return [0, 0];
  }
});

function destroyActor(actor) {
  if (!actor) return;

  actor.destroy();
};

function workspacesInView(view) {
  const target = view?._workspacesView ?? view;
  if (!target) return [];
  if (Array.isArray(target._workspaces)) return target._workspaces;
  return target._workspace ? [target._workspace] : [];
};

function findViewForMonitor(views, monitorIndex) {
  if (!Array.isArray(views)) return null;
  const direct = views[monitorIndex];
  if (direct && (!Number.isInteger(direct._monitorIndex) || direct._monitorIndex === monitorIndex)) {
    return direct;
  };
  return views.find(v => v?._monitorIndex === monitorIndex) ?? null;
};

export class WorkspaceIntegration {
  constructor() {
    this._overview = null;
    this._workspacesDisplay = null;
    this._thumbnailsBox = null;
    this._sources = new Map();
    this._overviewClones = new Map();
    this._observedActors = new Set();
    this._overviewSyncId = 0;
    this._workspaceAnimationClones = new Set();
  };

  enable(source) {
    this._overview = Main.overview;
    if (source instanceof Map) {
      this.setSources(source);
    } else {
      this.setSource(source);
    };

    Main.uiGroup.connectObject(CHILD_ADDED, (_group, child) => {
      if (child instanceof WorkspaceAnimationMonitorGroup) {
        this._addWorkspaceAnimationMonitorGroup(child);
      };
    }, this);

    Main.layoutManager.overviewGroup?.connectObject(CHILD_ADDED, (_group, child) => {
      if (child && ('_workspacesView' in child || '_thumbnails' in child)) {
        this._attachSecondaryDisplay(child);
        if (this._overview?.visible || this._overview?.visibleTarget) {
          this.queueSync();
        };
      };
    }, this);

    this._overview.connectObject(
      'showing', () => this._syncOverviewPreviews(),
      'shown', () => this._syncOverviewPreviews(),
      'hidden', () => this._clearOverviewClones(),
      this);

    const controls = this._overview._overview?.controls;
    this._workspacesDisplay = controls?._workspacesDisplay ?? null;
    this._thumbnailsBox = controls?._thumbnailsBox ?? null;

    this._workspacesDisplay?.connectObject(
      CHILD_ADDED, (_display, view) => this._attachWorkspacesView(view),
      'notify::visible', () => {
        if (this._workspacesDisplay?.visible && (this._overview?.visible || this._overview?.visibleTarget)) {
          this._syncOverviewPreviews();
        };
      },
      this);

    this._thumbnailsBox?.connectObject(
      CHILD_ADDED, (_box, thumbnail) => this._attachThumbnail(thumbnail),
      'notify::visible', () => {
        if (this._thumbnailsBox?.visible && (this._overview?.visible || this._overview?.visibleTarget)) {
          this._syncOverviewPreviews();
        };
      },
      this);

    global.workspace_manager.connectObject(
      'notify::n-workspaces', () => this.queueSync(),
      'workspaces-reordered', () => this.queueSync(),
      this);

    if (Main.overview.visible || Main.overview.visibleTarget) {
      this._syncOverviewPreviews();
    };
  };

  destroy() {
    this._cancelSync();
    Main.uiGroup.disconnectObject(this);
    Main.layoutManager.overviewGroup?.disconnectObject(this);
    this._workspacesDisplay?.disconnectObject(this);
    this._thumbnailsBox?.disconnectObject(this);
    this._workspacesDisplay = null;
    this._thumbnailsBox = null;
    if (this._overview) {
      this._overview.disconnectObject(this);
      this._overview = null;
    };
    global.workspace_manager.disconnectObject(this);
    this._sources.clear();
    this._clearOverviewClones();
    this._clearWorkspaceAnimationClones();
  };

  _sourceForMonitor(monitorIndex) {
    return Number.isInteger(monitorIndex) ? this._sources.get(monitorIndex) ?? null : null;
  };

  setSource(source) {
    if (!source) {
      this.setSources(null);
      return;
    };
    const primaryIndex = Main.layoutManager.primaryIndex ?? 0;
    this.setSources(new Map([[primaryIndex, source]]));
  };

  setSources(sourcesMap) {
    const next = new Map();
    if (sourcesMap instanceof Map) {
      for (const [monitorIndex, actor] of sourcesMap) {
        if (Number.isInteger(monitorIndex) && actor) {
          next.set(monitorIndex, actor);
        };
      };
    };

    let unchanged = next.size === this._sources.size;
    if (unchanged) {
      for (const [monitorIndex, actor] of next) {
        if (this._sources.get(monitorIndex) !== actor) {
          unchanged = false;
          break;
        };
      };
    };
    if (unchanged) return;

    this._cancelSync();
    this._clearOverviewClones();
    this._clearWorkspaceAnimationClones();
    this._sources = next;

    if (this._sources.size > 0 && (Main.overview.visible || Main.overview.visibleTarget)) {
      this._syncOverviewPreviews();
    };
  };

  desktopPointForStagePoint(stageX, stageY) {
		const primaryIndex = Main.layoutManager.primaryIndex;
		const monitor = Main.layoutManager.primaryMonitor;
		if (!monitor || (!Main.overview.visible && !Main.overview.visibleTarget)) {
			return null;
		};

		for (const {clone, target} of this._overviewClones.values()) {
			if (target?.monitorIndex !== primaryIndex) continue;
			const [x, y] = clone.get_transformed_position();
			const [width, height] = clone.get_transformed_size();
			if (width <= 0 || height <= 0 || stageX < x || stageX > x + width || stageY < y || stageY > y + height) {
				continue;
			};
			return {
				x: monitor.x + (stageX - x) * monitor.width / width,
				y: monitor.y + (stageY - y) * monitor.height / height,
			};
		};

		return null;
	};

  queueSync() {
    const overview = this._overview;
    if (!overview || this._sources.size === 0 || this._overviewSyncId ||
        (!overview.visible && !overview.visibleTarget)) return;

    this._overviewSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._overviewSyncId = 0;

      if (this._overview === overview && this._sources.size > 0 &&
          (overview.visible || overview.visibleTarget)) {
        this._syncOverviewPreviews();
      };

      return GLib.SOURCE_REMOVE;
    });

    GLib.Source.set_name_by_id(this._overviewSyncId, '[gwidgets] sync overview previews');
  };

  _cancelSync() {
    if (!this._overviewSyncId) return;

    GLib.Source.remove(this._overviewSyncId);
    this._overviewSyncId = 0;
  };

  _clearOverviewClones() {
    for (const actor of this._observedActors) {
      actor.disconnectObject(this);
    };
    this._observedActors.clear();
    for (const { clone } of [...this._overviewClones.values()]) {
      destroyActor(clone);
    };

    this._overviewClones.clear();
  };

  _observeOverviewActor(actor, setupSignals) {
    if (!actor || this._observedActors.has(actor)) return;
    this._observedActors.add(actor);
    actor.connectObject('destroy', () => this._observedActors.delete(actor), this);
    setupSignals(actor);
  };

  _clearWorkspaceAnimationClones() {
    for (const clone of [...this._workspaceAnimationClones]) {
      destroyActor(clone);
    };

    this._workspaceAnimationClones.clear();
  };

	_addWorkspaceAnimationClone(workspaceGroup) {
		const workspaceBackground = workspaceGroup?._background;
		const legacy = workspaceBackground instanceof Meta.BackgroundGroup;
		const monitor = workspaceGroup?._monitor ?? workspaceBackground?._monitor;
		const source = this._sourceForMonitor(monitor?.index);

		if (!source || !workspaceBackground || !monitor) return;

		const backgroundGroup = legacy ? workspaceBackground : workspaceBackground.get_first_child();

    if (!backgroundGroup) return;

    const clone = new Clutter.Clone({
      source,
      reactive: false,
      x: 0,
      y: 0,
      width: monitor.width,
      height: monitor.height
    });

    clone.opacity = source.opacity;
		const dim = source.get_effect('dim');
    if (dim?.factor > 0) {
      clone.add_effect(new Clutter.DesaturateEffect({factor: dim.factor}));
    };

    backgroundGroup.add_child(clone);
    backgroundGroup.connectObject(CHILD_ADDED, (_actor, child) => {
      if (child !== clone && clone.get_parent() === backgroundGroup) {
        backgroundGroup.set_child_above_sibling(clone, null);
      };
    }, clone);

    clone.connectObject('destroy', () => this._workspaceAnimationClones.delete(clone), clone);

    this._workspaceAnimationClones.add(clone);
    backgroundGroup.set_child_above_sibling(clone, null);
  };

  _addWorkspaceAnimationMonitorGroup(monitorGroup) {
    const monitorIndex = monitorGroup?._monitor?.index ?? monitorGroup?.index;
    if (!this._sourceForMonitor(monitorIndex)) return;

    for (const workspaceGroup of monitorGroup._workspaceGroups ?? []) {
      this._addWorkspaceAnimationClone(workspaceGroup);
    };
  };

  _workspaceTarget(workspace, monitor = null, monitorIndex = workspace?.monitorIndex) {
    const container = workspace?._background?._backgroundGroup;
    const source = this._sourceForMonitor(monitorIndex);
    const targetMonitor = monitor ?? Main.layoutManager.monitors?.[monitorIndex];
    if (!targetMonitor || !source || !container || workspace?.monitorIndex !== monitorIndex) {
      return null;
    };
    return {
      container,
      target: {
        source,
        monitorIndex,
        fillContainer: true,
        x: 0,
        y: 0,
        width: targetMonitor.width,
        height: targetMonitor.height,
        aboveSiblings: true,
        belowActor: null,
      },
    };
  };

  _thumbnailTarget(thumbnail, monitor = null, monitorIndex = thumbnail?.monitorIndex) {
    const container = thumbnail?._contents;
    const source = this._sourceForMonitor(monitorIndex);
    const targetMonitor = monitor ?? Main.layoutManager.monitors?.[monitorIndex];
    if (!targetMonitor || !source || !container || thumbnail?.monitorIndex !== monitorIndex) {
      return null;
    };
    return {
      container,
      target: {
        source,
        monitorIndex,
        fillContainer: false,
        x: targetMonitor.x,
        y: targetMonitor.y,
        width: targetMonitor.width,
        height: targetMonitor.height,
        aboveSiblings: false,
        belowActor: thumbnail._windows?.[0] ?? null,
      },
    };
  };

  _attachWorkspace(workspace) {
    const entry = this._workspaceTarget(workspace);
    if (entry) {
      this._ensureOverviewClone(entry.container, entry.target);
    };
  };

  _attachWorkspacesView(view) {
    const targetView = view?._workspacesView ?? view;
    const workspaces = workspacesInView(targetView);
    if (this._sources.size === 0 || !targetView) {
      return;
    };
    this._observeOverviewActor(targetView, observed => {
      observed.connectObject(CHILD_ADDED, (_v, child) => this._attachWorkspace(child), this);
    });
    for (const workspace of workspaces) {
      this._attachWorkspace(workspace);
    };
  };

  _attachThumbnailsBox(box) {
    if (!box || this._sources.size === 0) return;
    this._observeOverviewActor(box, observed => {
      observed.connectObject(
        CHILD_ADDED, (_b, thumbnail) => this._attachThumbnail(thumbnail),
        'notify::visible', () => {
          if (observed.visible && (this._overview?.visible || this._overview?.visibleTarget)) {
            this.queueSync();
          };
        },
        this);
    });
    for (const thumbnail of box._thumbnails ?? []) {
      this._attachThumbnail(thumbnail);
    };
  };

  _attachSecondaryDisplay(display) {
    if (!display || this._sources.size === 0) return;
    this._observeOverviewActor(display, observed => {
      observed.connectObject(CHILD_ADDED, (_d, child) => {
        if (child === observed._workspacesView || Array.isArray(child?._workspaces) || child?._workspace) {
          this._attachWorkspacesView(child);
          this.queueSync();
        } else if (child === observed._thumbnails || Array.isArray(child?._thumbnails)) {
          this._attachThumbnailsBox(child);
          this.queueSync();
        };
      }, this);
    });
    if (display._workspacesView) {
      this._attachWorkspacesView(display._workspacesView);
    };
    if (display._thumbnails) {
      this._attachThumbnailsBox(display._thumbnails);
    };
  };

  _attachThumbnail(thumbnail) {
    const entry = this._thumbnailTarget(thumbnail);
    if (entry) {
      this._ensureOverviewClone(entry.container, entry.target);
    };
  };

  _overviewPreviewTargets() {
    const controls = Main.overview._overview?.controls;
    const targets = new Map();

    if (!controls || this._sources.size === 0) {
      return targets;
    };

    const views = controls._workspacesDisplay?._workspacesViews;
    for (const monitorIndex of this._sources.keys()) {
      const monitor = Main.layoutManager.monitors?.[monitorIndex];
      if (!monitor) continue;

      const rawView = findViewForMonitor(views, monitorIndex);
      if (rawView && ('_workspacesView' in rawView || '_thumbnails' in rawView)) {
        this._attachSecondaryDisplay(rawView);
        for (const thumbnail of rawView._thumbnails?._thumbnails ?? []) {
          const thumbEntry = this._thumbnailTarget(thumbnail, monitor, monitorIndex);
          if (thumbEntry) {
            targets.set(thumbEntry.container, thumbEntry.target);
          };
        };
      } else if (rawView) {
        this._attachWorkspacesView(rawView);
      };

      for (const workspace of workspacesInView(rawView)) {
        const entry = this._workspaceTarget(workspace, monitor, monitorIndex);
        if (entry) {
          targets.set(entry.container, entry.target);
        };
      };
    };

    for (const thumbnail of controls._thumbnailsBox?._thumbnails ?? []) {
      const monitorIndex = thumbnail?.monitorIndex;
      if (!this._sourceForMonitor(monitorIndex)) continue;
      const monitor = Main.layoutManager.monitors?.[monitorIndex];
      if (!monitor) continue;
      const entry = this._thumbnailTarget(thumbnail, monitor, monitorIndex);
      if (entry) {
        targets.set(entry.container, entry.target);
      };
    };

    return targets;
  };

  _restackOverviewClone(container, clone, target) {
    if (clone.get_parent() !== container) return;

    if (target.belowActor && target.belowActor.get_parent() === container) {
      container.set_child_below_sibling(clone, target.belowActor);
    } else if (target.aboveSiblings) {
      if (container.get_last_child?.() !== clone) {
        container.set_child_above_sibling(clone, null);
      };
    } else if (container.get_first_child?.() !== clone) {
      container.set_child_below_sibling(clone, null);
    };
  };

  _ensureOverviewClone(container, target) {
    const record = this._overviewClones.get(container);

    if (record && record.clone.source === target.source) {
      record.target = target;
      if (!target.fillContainer) {
        if (record.clone.x !== target.x || record.clone.y !== target.y) {
          record.clone.set_position(target.x, target.y);
        };
        if (record.clone.width !== target.width || record.clone.height !== target.height) {
          record.clone.set_size(target.width, target.height);
        };
      };
      this._restackOverviewClone(container, record.clone, record.target);
      return;
    };

    if (record) {
      destroyActor(record.clone);
    };
    this._addOverviewClone(container, target);
  };

  _addOverviewClone(container, target) {
    const clone = target.fillContainer
      ? new ZeroSizeClone({
          source: target.source,
          reactive: false,
          x_expand: true,
          y_expand: true,
          x_align: Clutter.ActorAlign.FILL,
          y_align: Clutter.ActorAlign.FILL,
        })
      : new Clutter.Clone({
          source: target.source,
          reactive: false,
        });

    const record = { clone, target };

    if (!target.fillContainer) {
      clone.set_position(target.x, target.y);
      clone.set_size(target.width, target.height);
    };

    container.add_child(clone);

    container.connectObject(CHILD_ADDED, (_actor, child) => {
      if (child !== clone) {
        this._restackOverviewClone(container, clone, record.target);
      };
    }, clone);

    clone.connectObject('destroy', () => {
      if (this._overviewClones.get(container)?.clone === clone) {
        this._overviewClones.delete(container);
      };
    }, clone);

    this._overviewClones.set(container, record);
    this._restackOverviewClone(container, clone, record.target);
  };

  _syncOverviewPreviews() {
    const targets = this._overviewPreviewTargets();

    for (const [container, record] of [...this._overviewClones]) {
      const target = targets.get(container);
      if (!target || record.clone.source !== target.source) {
        destroyActor(record.clone);
      };
    };

    for (const [container, target] of targets) {
      this._ensureOverviewClone(container, target);
    };
  };
};
