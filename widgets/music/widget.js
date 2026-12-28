import {watchSettings} from '../../utils/widget.js';
import {SUPPORTED_RATIOS} from '../../utils/widgetSize.js';
import {createCard} from './card.js';
import {Controller} from './controller.js';
import {clearPlaybackSnapshots} from './mprisState.js';
import {clearArtworkCache} from './artwork.js';
import {clearLyricsCache} from './lyricsProvider.js';
import {sessionBus, resetSessionBus} from './transport.js';
import {SystemMediaControls} from './systemMediaControls.js';

export {style} from './card.js';
export {SystemMediaControls};

export const type = 'music';
export const label = 'Media Player';
export const stylesheet = 'widgets/music/stylesheet.css';
export const defaultSize = '20:9';
export const supportedSizes = SUPPORTED_RATIOS;

export let systemMediaControls = null;

export function initialize({settings}) {
	systemMediaControls = new SystemMediaControls(settings);
	systemMediaControls.enable();
};

export function cleanup() {
	systemMediaControls?.destroy();
	systemMediaControls = null;
	clearPlaybackSnapshots();
	clearArtworkCache();
	clearLyricsCache();
	resetSessionBus();
};

export function render({body, createLabel, theme, sizeForWidget, widget, settings, editMode, refresh, isPreview = false}) {
	if (!isPreview) {
		watchSettings(body, settings, ['music-ignore-browsers'], refresh);
	};
	const [widgetWidth, widgetHeight] = sizeForWidget ? sizeForWidget(widget) : [394, 190];
	const card = createCard(theme, createLabel, widgetWidth, widgetHeight,
		isPreview ? false : settings.get_boolean('music-blurred-background'));
	body.add_child(card.container);
	if (isPreview) {
		card.container.connectObject('destroy', () => card.destroy?.(), card.container);
		return;
	};
	const controller = new Controller(card, sessionBus(), settings, editMode, widget?.id ?? 'default');

	card.container.connectObject('destroy', () => controller.destroy(), card.container);
	controller.start();
};
