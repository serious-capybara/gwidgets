import Clutter from 'gi://Clutter';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {VERTICAL} from '../compatibility.js';

export const CARD_WIDTH = 430;

export function createCard(record, options) {
	const canAdd = options.canAdd !== false;
	const card = new St.BoxLayout({
		...VERTICAL,
		width: CARD_WIDTH,
		can_focus: true,
		x_align: Clutter.ActorAlign.CENTER,
		style_class: 'widget-gallery-preview-item',
		accessible_name: canAdd
			? _('Add %s widget to Desktop').replace('%s', record.label)
			: _('%s (Added)').replace('%s', record.label),
	});

	try {
		const content = new St.BoxLayout({
			...VERTICAL,
			width: CARD_WIDTH,
			x_align: Clutter.ActorAlign.CENTER,
			y_expand: true,
			style_class: 'widget-gallery-preview-content',
		});
		card.add_child(content);

		const preview = new St.Widget({
			layout_manager: new Clutter.FixedLayout(),
			width: CARD_WIDTH,
			height: options.previewHeight,
			x_align: Clutter.ActorAlign.CENTER,
			reactive: canAdd,
			track_hover: canAdd,
			opacity: canAdd ? 255 : 150,
			style_class: 'widget-gallery-card-preview',
			clip_to_allocation: true,
		});
		content.add_child(preview);
		const rendered = options.createPreview(record.type, record.defaultSize, CARD_WIDTH, options.previewHeight);
		if (rendered) {
			preview.add_child(rendered);
		};
		if (canAdd) {
			preview.connectObject('button-press-event', (_actor, event) =>
				options.drag.begin(preview, record, event, record.defaultSize), preview);
			preview.connectObject('button-release-event', (_actor, event) => {
				if (event.get_button() === 1 && !options.drag.suppressClick) {
					options.onAdd(record, record.defaultSize);
				};
				return Clutter.EVENT_STOP;
			}, preview);
		};

		const titleRow = new St.BoxLayout({
			width: CARD_WIDTH,
			x_align: Clutter.ActorAlign.CENTER,
			style_class: 'widget-gallery-title-row',
		});
		content.add_child(titleRow);
		titleRow.add_child(new St.Widget({x_expand: true}));
		titleRow.add_child(new St.Label({
			text: record.label,
			style_class: 'widget-gallery-preview-title',
			y_align: Clutter.ActorAlign.CENTER,
		}));
		if (!canAdd) {
			titleRow.add_child(new St.Label({
				text: _('Added'),
				style_class: 'widget-gallery-added-badge',
				y_align: Clutter.ActorAlign.CENTER,
			}));
		};
		titleRow.add_child(new St.Widget({x_expand: true}));

		card._focusButton = card;
		card.connectObject('key-press-event', (_actor, event) => {
			const symbol = event.get_key_symbol();
			if (canAdd && [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(symbol)) {
				options.onAdd(record, record.defaultSize);
				return Clutter.EVENT_STOP;
			};
			return options.onKeyPress(card, event);
		}, card);

		return card;
	} catch (error) {
		card.destroy();
		throw error;
	};
};
