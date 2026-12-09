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

export class WorkspaceIntegration {
  constructor() {
    this._overview = null;
    this._workspacesDisplay = null;
    this._thumbnailsBox = null;
    this._source = null;
    this._overviewClones = new Map();
    this._observedViews = new Set();
    this._overviewSyncId = 0;
    this._workspaceAnimationClones = new Set();
  };

  enable(source) {
    this._overview = Main.overview;
    this.setSource(source);

    Main.uiGroup.connectObject(CHILD_ADDED, (_group, child) => {
      if (child instanceof WorkspaceAnimationMonitorGroup) {
        this._addWorkspaceAnimationMonitorGroup(child);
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
    this._workspacesDisplay?.disconnectObject(this);
    this._thumbnailsBox?.disconnectObject(this);
    this._workspacesDisplay = null;
    this._thumbnailsBox = null;
    if (this._overview) {
      this._overview.disconnectObject(this);
      this._overview = null;
    };
    global.workspace_manager.disconnectObject(this);
    this._source = null;
    this._clearOverviewClones();
    this._clearWorkspaceAnimationClones();
  };

  setSource(source) {
    if (source === this._source) return;

    this._cancelSync();
    this._clearOverviewClones();
    this._clearWorkspaceAnimationClones();
    this._source = source;

    if (source && (Main.overview.visible || Main.overview.visibleTarget)) {
      this._syncOverviewPreviews();
    };
  };

  desktopPointForStagePoint(stageX, stageY) {
		const monitor = Main.layoutManager.primaryMonitor;
		if (!monitor || (!Main.overview.visible && !Main.overview.visibleTarget)) {
			return null;
		};

		for (const {clone} of this._overviewClones.values()) {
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
    const source = this._source;
    if (!overview || !source || this._overviewSyncId ||
        (!overview.visible && !overview.visibleTarget)) return;

    this._overviewSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._overviewSyncId = 0;

      if (this._overview === overview && this._source === source &&
          (overview.visible || overview.visibleTarget)) {
        this._syncOverviewPreviews();
      };

      return GLib.SOURCE_REMOVE;
    });

    GLib.Source.set_name_by_id(this._overviewSyncId, '[gwidgets] sync overview previews');
  };

  _cancelSync() {
    if (!this._overviewSyncId) return;

    GLib.source_remove(this._overviewSyncId);
    this._overviewSyncId = 0;
  };

  _clearOverviewClones() {
    for (const view of this._observedViews) {
      view.disconnectObject(this);
    };
    this._observedViews.clear();
    for (const { clone } of [...this._overviewClones.values()]) {
      destroyActor(clone);
    };

    this._overviewClones.clear();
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

		if (!this._source || !workspaceBackground || monitor?.index !== Main.layoutManager.primaryIndex) return;

		const backgroundGroup = legacy ? workspaceBackground : workspaceBackground.get_first_child();

    if (!backgroundGroup) return;

    const clone = new Clutter.Clone({
      source: this._source,
      reactive: false,
      x: 0,
      y: 0,
      width: monitor.width,
      height: monitor.height
    });

    clone.opacity = this._source.opacity;
		const dim = this._source.get_effect('dim');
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
    if (monitorGroup.index !== Main.layoutManager.primaryIndex) return;

    for (const workspaceGroup of monitorGroup._workspaceGroups ?? []) {
      this._addWorkspaceAnimationClone(workspaceGroup);
    };
  };

  _workspaceTarget(workspace, monitor = Main.layoutManager.primaryMonitor, primaryIndex = Main.layoutManager.primaryIndex) {
    const container = workspace?._background?._backgroundGroup;
    if (!monitor || !this._source || !container || workspace.monitorIndex !== primaryIndex) {
      return null;
    };
    return {
      container,
      target: {
        fillContainer: true,
        x: 0,
        y: 0,
        width: monitor.width,
        height: monitor.height,
        aboveSiblings: true,
        belowActor: null,
      },
    };
  };

  _thumbnailTarget(thumbnail, monitor = Main.layoutManager.primaryMonitor, primaryIndex = Main.layoutManager.primaryIndex) {
    const container = thumbnail?._contents;
    if (!monitor || !this._source || !container || thumbnail.monitorIndex !== primaryIndex) {
      return null;
    };
    return {
      container,
      target: {
        fillContainer: false,
        x: monitor.x,
        y: monitor.y,
        width: monitor.width,
        height: monitor.height,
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
    if (!this._source || !view || !Array.isArray(view._workspaces)) {
      return;
    };
    if (!this._observedViews.has(view)) {
      this._observedViews.add(view);
      view.connectObject(
        CHILD_ADDED, (_v, child) => this._attachWorkspace(child),
        'destroy', () => this._observedViews.delete(view),
        this);
    };
    for (const workspace of view._workspaces) {
      this._attachWorkspace(workspace);
    };
  };

  _attachThumbnail(thumbnail) {
    const entry = this._thumbnailTarget(thumbnail);
    if (entry) {
      this._ensureOverviewClone(entry.container, entry.target);
    };
  };

  _overviewPreviewTargets() {
    const monitor = Main.layoutManager.primaryMonitor;
    const primaryIndex = Main.layoutManager.primaryIndex;
    const controls = Main.overview._overview?.controls;
    const targets = new Map();

    if (!monitor || !controls || !this._source) {
      return targets;
    };

    const workspaceView = controls._workspacesDisplay?._workspacesViews?.[primaryIndex];
    if (workspaceView) {
      this._attachWorkspacesView(workspaceView);
    };

    for (const workspace of workspaceView?._workspaces ?? []) {
      const entry = this._workspaceTarget(workspace, monitor, primaryIndex);
      if (entry) {
        targets.set(entry.container, entry.target);
      };
    };

    for (const thumbnail of controls._thumbnailsBox?._thumbnails ?? []) {
      const entry = this._thumbnailTarget(thumbnail, monitor, primaryIndex);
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

    if (record && record.clone.source === this._source) {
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
          source: this._source,
          reactive: false,
          x_expand: true,
          y_expand: true,
          x_align: Clutter.ActorAlign.FILL,
          y_align: Clutter.ActorAlign.FILL,
        })
      : new Clutter.Clone({
          source: this._source,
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
      if (!targets.has(container) || record.clone.source !== this._source) {
        destroyActor(record.clone);
      };
    };

    for (const [container, target] of targets) {
      this._ensureOverviewClone(container, target);
    };
  };
};
