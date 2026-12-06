import Clutter from 'gi://Clutter';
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

class BlurredSurface {
	constructor(owner, options = {}) {
		this._owner = owner;
		this._options = options;
		this._surface = null;
		this._manager = null;
		this._pipeline = null;
	};

	create() {
		try {
			const monitor = Main.layoutManager.primaryMonitor;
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

			const wallpaper = new St.Widget({width: monitor.width, height: monitor.height});
			wallpaper.connectObject('child-added', (container, child) => {
				if (child instanceof Meta.BackgroundActor)
					container.set_child_below_sibling(child, null);
			}, this._surface);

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

			this._manager = new Background.BackgroundManager({
				container: wallpaper, monitorIndex: Main.layoutManager.primaryIndex,
				controlPosition: false,
			});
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
		const pipeline = this._pipeline;
		const owner = this._owner;
		this._surface = null;
		this._manager = null;
		this._pipeline = null;
		this._owner = null;
		owner.disconnectObject(surface);
		pipeline?.destroy();
		manager?.destroy();

	};
};

export function createBlurredSurface(owner, options = {}) {
	return new BlurredSurface(owner, options).create();
};
