import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import {createBlurEffect} from '../compatibility.js';


export function raiseActor(actor) {
	const parent = actor.get_parent();
	if (parent) {
		parent.set_child_above_sibling(actor, null);
	};
};

const sharedWallpapers = new Map();

function teardownSharedWallpaper(layer) {
	const entry = sharedWallpapers.get(layer);
	if (!entry) return;
	sharedWallpapers.delete(layer);
	if (entry.releaseIdleId) {
		GLib.Source.remove(entry.releaseIdleId);
		entry.releaseIdleId = 0;
	};
	const {host, manager} = entry;
	entry.host = null;
	entry.wallpaper = null;
	entry.manager = null;
	Main.layoutManager.disconnectObject(host);
	manager?.destroy();
	host?.destroy();
};

export function cleanupAllSharedWallpapers() {
	for (const layer of [...sharedWallpapers.keys()]) {
		teardownSharedWallpaper(layer);
	};
};

function acquireSharedWallpaper(layer, monitorIndex) {
	if (!layer) return null;
	let entry = sharedWallpapers.get(layer);
	if (entry && entry.monitorIndex === monitorIndex && entry.host) {
		if (entry.releaseIdleId) {
			GLib.Source.remove(entry.releaseIdleId);
			entry.releaseIdleId = 0;
		};
		entry.refs++;
		layer.set_child_below_sibling(entry.host, null);
		return entry;
	};
	if (entry) {
		teardownSharedWallpaper(layer);
	};

	const monitor = Main.layoutManager.monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
	if (!monitor) return null;
	const host = new St.Widget({
		name: 'widgets-shared-wallpaper',
		x: 0,
		y: 0,
		width: monitor.width,
		height: monitor.height,
		opacity: 0,
		reactive: false,
		layout_manager: new Clutter.FixedLayout(),
	});
	const wallpaper = new St.Widget({width: monitor.width, height: monitor.height});
	wallpaper.connectObject('child-added', (container, child) => {
		if (child instanceof Meta.BackgroundActor)
			container.set_child_below_sibling(child, null);
	}, host);
	host.add_child(wallpaper);
	layer.insert_child_at_index(host, 0);

	const manager = new Background.BackgroundManager({
		container: wallpaper,
		monitorIndex,
		controlPosition: false,
	});

	entry = {
		layer,
		monitorIndex,
		host,
		wallpaper,
		manager,
		refs: 1,
		releaseIdleId: 0,
	};
	sharedWallpapers.set(layer, entry);

	host.connectObject('destroy', () => {
		if (sharedWallpapers.get(layer) === entry) {
			sharedWallpapers.delete(layer);
			if (entry.releaseIdleId) {
				GLib.Source.remove(entry.releaseIdleId);
				entry.releaseIdleId = 0;
			};
			Main.layoutManager.disconnectObject(host);
			const mgr = entry.manager;
			entry.manager = null;
			entry.host = null;
			entry.wallpaper = null;
			mgr?.destroy();
		};
	}, host);

	Main.layoutManager.connectObject('monitors-changed', () => {
		const updated = Main.layoutManager.monitors[entry.monitorIndex] ?? Main.layoutManager.primaryMonitor;
		if (!updated || !entry.host || !entry.wallpaper) return;
		entry.host.set_position(0, 0);
		entry.host.set_size(updated.width, updated.height);
		entry.wallpaper.set_position(0, 0);
		entry.wallpaper.set_size(updated.width, updated.height);
	}, host);

	return entry;
};

function releaseSharedWallpaper(entry) {
	if (!entry) return;
	entry.refs = Math.max(0, entry.refs - 1);
	if (entry.refs > 0 || entry.releaseIdleId || !sharedWallpapers.has(entry.layer)) return;
	// Defer teardown so layout/theme rebuilds reuse the active BackgroundManager.
	entry.releaseIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
		entry.releaseIdleId = 0;
		if (entry.refs === 0) {
			teardownSharedWallpaper(entry.layer);
		};
		return GLib.SOURCE_REMOVE;
	});
};

class BlurredSurface {
	constructor(owner, options = {}) {
		this._owner = owner;
		this._options = options;
		this._surface = null;
		this._manager = null;
		this._sharedWallpaper = null;
		this._wallpaperActor = null;
		this._pipeline = null;
	};

	create() {
		try {
			const monitorIndex = Number.isInteger(this._options.monitorIndex)
				? this._options.monitorIndex
				: Main.layoutManager.primaryIndex;
			const monitor = Main.layoutManager.monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
			const useBmsPipeline = typeof this._options.attachPipeline === 'function';
			this._surface = new St.Widget({
				reactive: false,
				layout_manager: useBmsPipeline ? new Clutter.BinLayout() : new Clutter.FixedLayout(),
				x_expand: true,
				y_expand: true,
				x_align: Clutter.ActorAlign.FILL,
				y_align: Clutter.ActorAlign.FILL,
				clip_to_allocation: true,
			});
			this._surface.connectObject('destroy', () => this._releaseResources(), this._surface);

			const shared = acquireSharedWallpaper(this._owner?.get_parent?.(), monitorIndex);
			let wallpaper;
			if (shared) {
				this._sharedWallpaper = shared;
				wallpaper = new Clutter.Clone({
					source: shared.wallpaper,
					width: shared.wallpaper.width,
					height: shared.wallpaper.height,
					reactive: false,
				});
				shared.wallpaper.connectObject(
					'notify::width', () => wallpaper.set_size(shared.wallpaper.width, shared.wallpaper.height),
					'notify::height', () => wallpaper.set_size(shared.wallpaper.width, shared.wallpaper.height),
					this._surface
				);
			} else {
				wallpaper = new St.Widget({width: monitor?.width ?? 1920, height: monitor?.height ?? 1080});
				wallpaper.connectObject('child-added', (container, child) => {
					if (child instanceof Meta.BackgroundActor)
						container.set_child_below_sibling(child, null);
				}, this._surface);
			};
			this._wallpaperActor = wallpaper;

			let redrawTarget = null;
			if (useBmsPipeline) {
				const source = new St.Widget({
					reactive: false,
					layout_manager: new Clutter.FixedLayout(),
					opacity: 0,
					clip_to_allocation: true,
				});
				source.add_constraint(new Clutter.BindConstraint({
					source: this._surface,
					coordinate: Clutter.BindCoordinate.SIZE,
				}));
				source.add_child(wallpaper);
				this._surface.add_child(source);

				const contentActor = new St.Widget({
					reactive: false,
					x_expand: true,
					y_expand: true,
					x_align: Clutter.ActorAlign.FILL,
					y_align: Clutter.ActorAlign.FILL,
					clip_to_allocation: true,
				});
				const clone = new Clutter.Clone({source});
				clone.add_constraint(new Clutter.BindConstraint({
					source: contentActor,
					coordinate: Clutter.BindCoordinate.SIZE,
				}));
				contentActor.add_child(clone);
				this._surface.add_child(contentActor);
				this._pipeline = this._options.attachPipeline(contentActor, this._options);
				if (!this._pipeline) {
					this._surface.add_effect(createBlurEffect({
						brightness: this._options.brightness ?? 1,
						radius: this._options.radius ?? 18,
						mode: Shell.BlurMode.ACTOR,
					}));
				}
				redrawTarget = contentActor;
			} else {
				this._surface.add_child(wallpaper);
				this._surface.add_effect(createBlurEffect({
					brightness: this._options.brightness ?? 1,
					radius: this._options.radius ?? 18,
					mode: Shell.BlurMode.ACTOR,
				}));
			}

			if (!shared) {
				this._manager = new Background.BackgroundManager({
					container: wallpaper, monitorIndex,
					controlPosition: false,
				});
			};
			const syncPosition = () => {
				wallpaper.set_position(-this._owner.x, -this._owner.y);
				redrawTarget?.queue_redraw();
			};
			this._owner.connectObject('notify::x', syncPosition, 'notify::y', syncPosition, this._surface);
			syncPosition();
			return this._surface;
		} catch (error) {
			this.destroy();
			throw error;
		};
	};

	destroy() {
		if (!this._surface) return;

		const surface = this._surface;
		this._releaseResources();
		surface.destroy();
	};

	_releaseResources() {
		if (!this._surface) return;

		const surface = this._surface;
		const manager = this._manager;
		const shared = this._sharedWallpaper;
		const pipeline = this._pipeline;
		const owner = this._owner;
		this._surface = null;
		this._manager = null;
		this._sharedWallpaper = null;
		this._wallpaperActor = null;
		this._pipeline = null;
		this._owner = null;
		owner?.disconnectObject(surface);
		shared?.wallpaper?.disconnectObject(surface);
		pipeline?.destroy();
		manager?.destroy();
		releaseSharedWallpaper(shared);

	};
};

export function createBlurredSurface(owner, options = {}) {
	return new BlurredSurface(owner, options).create();
};
