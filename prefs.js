import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {createGeneralPage} from './preferences/generalPage.js';
import {
	createAboutPage,
	createAppLauncherPage,
	createAppearancePage,
	createBatteryPage,
	createCalendarPage,
	createClockPage,
	createDigitalClockPage,
	createEventsPage,
	createGitHubPage,
	createMusicPage,
	createPhotosPage,
	createScreenTimePage,
	createStocksPage,
	createTasksPage,
	createWeatherPage,
} from './preferences/widgetPages.js';

function createSidebarRow(section) {
	const box = new Gtk.Box({
		orientation: Gtk.Orientation.HORIZONTAL,
		spacing: 12,
		margin_top: 8,
		margin_bottom: 8,
		margin_start: 8,
		margin_end: 8,
	});

	box.append(new Gtk.Image({
		icon_name: section.iconName,
		pixel_size: 16,
	}));

	box.append(new Gtk.Label({
		label: section.title,
		xalign: 0,
		hexpand: true,
		ellipsize: Pango.EllipsizeMode.END,
	}));

	const row = new Gtk.ListBoxRow({child: box});
	row._sectionId = section.id;
	row._sectionTitle = section.title;
	return row;
}

export default class WidgetsPreferences extends ExtensionPreferences {
	fillPreferencesWindow(window) {
		const settings = this.getSettings();
		window.set_default_size(940, 680);
		window.set_title(_('Desktop Widgets'));

		const toastOverlay = new Adw.ToastOverlay();
		const splitView = new Adw.NavigationSplitView({
			min_sidebar_width: 240,
			max_sidebar_width: 290,
		});

		const context = {
			settings,
			window,
			toastOverlay,
			metadata: this.metadata,
			_,
		};

		const sections = [
			{id: 'general', title: _('General'), iconName: 'preferences-system-symbolic', build: () => createGeneralPage(context)},
			{id: 'appearance', title: _('Appearance'), iconName: 'applications-graphics-symbolic', build: () => createAppearancePage(context)},
			{id: 'clock', title: _('Analog Clock Widget'), iconName: 'preferences-system-time-symbolic', build: () => createClockPage(context)},
			{id: 'digitalclock', title: _('Digital Clock Widget'), iconName: 'alarm-symbolic', build: () => createDigitalClockPage(context)},
			{id: 'calendar', title: _('Calendar Widget'), iconName: 'x-office-calendar-symbolic', build: () => createCalendarPage(context)},
			{id: 'events', title: _('Events Widget'), iconName: 'office-calendar-symbolic', build: () => createEventsPage(context)},
			{id: 'weather', title: _('Weather Widget'), iconName: 'weather-few-clouds-symbolic', build: () => createWeatherPage(context)},
			{id: 'photos', title: _('Photos Widget'), iconName: 'image-x-generic-symbolic', build: () => createPhotosPage(context)},
			{id: 'battery', title: _('Battery Widget'), iconName: 'battery-level-100-symbolic', build: () => createBatteryPage(context)},
			{id: 'music', title: _('Music Widget'), iconName: 'audio-x-generic-symbolic', build: () => createMusicPage(context)},
			{id: 'todo', title: _('Tasks Widget'), iconName: 'view-list-symbolic', build: () => createTasksPage(context)},
			{id: 'github', title: _('GitHub Widget'), iconName: 'system-users-symbolic', build: () => createGitHubPage(context)},
			{id: 'applauncher', title: _('App Launcher Widget'), iconName: 'view-app-grid-symbolic', build: () => createAppLauncherPage(context)},
			{id: 'screentime', title: _('Screen Time Widget'), iconName: 'preferences-system-time-symbolic', build: () => createScreenTimePage(context)},
			{id: 'stocks', title: _('Stocks Widget'), iconName: 'utilities-system-monitor-symbolic', build: () => createStocksPage(context)},
			{id: 'about', title: _('About'), iconName: 'dialog-information-symbolic', build: () => createAboutPage(context)},
		];

		const stack = new Gtk.Stack({
			transition_type: Gtk.StackTransitionType.CROSSFADE,
			transition_duration: 150,
			hexpand: true,
			vexpand: true,
		});

		const listBox = new Gtk.ListBox({
			selection_mode: Gtk.SelectionMode.SINGLE,
			css_classes: ['navigation-sidebar'],
		});

		let firstRow = null;
		for (const section of sections) {
			stack.add_named(section.build(), section.id);
			const row = createSidebarRow(section);
			if (!firstRow) {
				firstRow = row;
			};
			listBox.append(row);
		};

		const sidebarToolbar = new Adw.ToolbarView();
		sidebarToolbar.add_top_bar(new Adw.HeaderBar({show_end_title_buttons: false}));
		sidebarToolbar.set_content(new Gtk.ScrolledWindow({
			hscrollbar_policy: Gtk.PolicyType.NEVER,
			vexpand: true,
			child: listBox,
		}));

		const sidebarPage = new Adw.NavigationPage({
			title: _('Desktop Widgets'),
			child: sidebarToolbar,
		});

		const contentToolbar = new Adw.ToolbarView();
		contentToolbar.add_top_bar(new Adw.HeaderBar({show_start_title_buttons: false}));
		contentToolbar.set_content(stack);

		const contentPage = new Adw.NavigationPage({
			title: sections[0].title,
			child: contentToolbar,
		});

		listBox.connect('row-selected', (_box, row) => {
			if (!row) {
				return;
			};
			stack.set_visible_child_name(row._sectionId);
			contentPage.set_title(row._sectionTitle);
			splitView.set_show_content(true);
		});

		if (firstRow) {
			listBox.select_row(firstRow);
		};

		splitView.set_sidebar(sidebarPage);
		splitView.set_content(contentPage);
		toastOverlay.set_child(splitView);

		const breakpoint = Adw.Breakpoint.new(Adw.BreakpointCondition.parse('max-width: 640sp'));
		breakpoint.add_setter(splitView, 'collapsed', true);
		window.add_breakpoint(breakpoint);

		window.set_content(toastOverlay);
	};
}
