import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {hasSetting} from '../compatibility.js';
import {warn} from '../logger.js';
import {
	BMS_EXTENSION_UUID,
	BMS_ROOT_SCHEMA,
	BMS_WATCHED_WINDOW_LIST_KEYS,
	BMS_WINDOW_LIST_SCHEMA,
	configurePipelineEffects,
	createBmsSettings,
	parseBmsPipelineStyle,
	resolveBmsPipelineId,
} from '../utils/blurMyShell.js';

export class BlurMyShellBridge {
	constructor() {
		this._rootSettings = null;
		this._windowListSettings = null;
		this._onChanged = null;
		this._extensionStateId = 0;
		this._pipelineClass = null;
		this._loadingPipeline = false;
		this._destroyed = false;
	}

	enable(onChanged) {
		this._destroyed = false;
		this._onChanged = onChanged;
		this._ensureSettings();
		this._connectExtensionManager();
		this._ensurePipelineClass();
	}

	_connectExtensionManager() {
		if (!Main.extensionManager || this._extensionStateId)
			return;
		this._extensionStateId = Main.extensionManager.connect(
			'extension-state-changed',
			(_manager, extension) => {
				if (extension?.uuid !== BMS_EXTENSION_UUID)
					return;
				this._pipelineClass = null;
				this._ensureSettings();
				this._ensurePipelineClass();
				this._onChanged?.();
			}
		);
	}

	_disconnectSettings() {
		this._rootSettings?.disconnectObject(this);
		this._windowListSettings?.disconnectObject(this);
		this._rootSettings = null;
		this._windowListSettings = null;
	}

	_ensureSettings() {
		this._disconnectSettings();
		this._rootSettings = createBmsSettings(BMS_ROOT_SCHEMA);
		this._windowListSettings = createBmsSettings(BMS_WINDOW_LIST_SCHEMA);

		if (this._windowListSettings) {
			const notify = () => {
				this._ensurePipelineClass();
				this._onChanged?.();
			};
			for (const key of BMS_WATCHED_WINDOW_LIST_KEYS) {
				if (hasSetting(this._windowListSettings, key))
					this._windowListSettings.connectObject(`changed::${key}`, notify, this);
			}
		}

		if (this._rootSettings && hasSetting(this._rootSettings, 'pipelines')) {
			this._rootSettings.connectObject('changed::pipelines', () => {
				const bms = global.blur_my_shell;
				if (this._pipelineClass && bms?._effects_manager && bms?._pipelines_manager)
					return;
				this._onChanged?.();
			}, this);
		}
	}

	async _ensurePipelineClass() {
		if (this._destroyed || this._pipelineClass || this._loadingPipeline)
			return;

		const bms = global.blur_my_shell;
		if (!bms?.dir || !bms._effects_manager || !bms._pipelines_manager)
			return;

		this._loadingPipeline = true;
		try {
			const moduleFile = bms.dir.resolve_relative_path('pipelines/pipeline.js');
			if (!moduleFile?.query_exists(null))
				return;

			const mod = await import(moduleFile.get_uri());
			if (!this._destroyed && mod?.Pipeline) {
				this._pipelineClass = mod.Pipeline;
				this._onChanged?.();
			}
		} catch (error) {
			warn('blur-my-shell', `Could not load Blur My Shell Pipeline: ${error.message}`);
		} finally {
			this._loadingPipeline = false;
		}
	}

	state(isDark) {
		const installed = Boolean(this._windowListSettings);
		const blur = installed && hasSetting(this._windowListSettings, 'blur')
			? this._windowListSettings.get_boolean('blur')
			: false;
		const bms = global.blur_my_shell;
		const pipelineAvailable = Boolean(
			blur &&
			this._pipelineClass &&
			bms?._effects_manager &&
			bms?._pipelines_manager
		);
		const pipelineId = resolveBmsPipelineId(this._windowListSettings, isDark);
		const parsed = parseBmsPipelineStyle(this._rootSettings, pipelineId);

		return {
			installed,
			blur,
			pipelineAvailable,
			pipelineId,
			pipelineName: parsed.name,
			radius: parsed.radius,
			brightness: parsed.brightness,
			tint: parsed.tint,
		};
	}

	attachPipeline(targetActor, pipelineId, options = {}) {
		const bms = global.blur_my_shell;
		if (!this._pipelineClass || !bms?._effects_manager || !bms?._pipelines_manager)
			return null;

		let destroyed = false;
		let pipeline = null;
		const applyOptions = () => {
			if (!destroyed && pipeline)
				configurePipelineEffects(pipeline, options);
		};

		pipeline = new this._pipelineClass(
			bms._effects_manager,
			bms._pipelines_manager,
			pipelineId,
			targetActor,
			{on_effect_updated: applyOptions}
		);
		applyOptions();

		const observedId = pipeline.pipeline_id;
		const signalId = observedId && typeof bms._pipelines_manager.connect === 'function'
			? bms._pipelines_manager.connect(`${observedId}::pipeline-updated`, applyOptions)
			: 0;

		return {
			destroy() {
				destroyed = true;
				if (signalId) {
					try {
						bms._pipelines_manager?.disconnect(signalId);
					} catch {
						// PipelinesManager may already be torn down during shell shutdown
					}
				}
				pipeline.destroy();
			},
		};
	}

	destroy() {
		this._destroyed = true;
		if (this._extensionStateId && Main.extensionManager) {
			Main.extensionManager.disconnect(this._extensionStateId);
			this._extensionStateId = 0;
		}
		this._disconnectSettings();
		this._pipelineClass = null;
		this._onChanged = null;
	}
}
