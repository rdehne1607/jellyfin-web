import { afterEach, expect, it, vi } from 'vitest';
import { MediaLibraryCreator } from './mediaLibraryCreator';

const { getDrives, addVirtualFolder, showError } = vi.hoisted(() => ({
    getDrives: vi.fn(),
    addVirtualFolder: vi.fn().mockResolvedValue(undefined),
    showError: vi.fn()
}));

vi.mock('@jellyfin/sdk/lib/utils/api/environment-api', () => ({ getEnvironmentApi: () => ({ getDrives }) }));
vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: { getApi: () => ({}), currentApiClient: () => ({ addVirtualFolder }) }
}));
vi.mock('../../lib/globalize', () => ({
    default: { translateHtml: html => html, translate: key => key }
}));
vi.mock('../../utils/dom', () => ({ default: { parentWithClass: (node, name) => node.closest('.' + name) } }));
vi.mock('../alert', () => ({ default: showError }));
vi.mock('../toast/toast', () => ({ default: vi.fn() }));
vi.mock('../loading/loading', () => ({ default: { show: vi.fn(), hide: vi.fn() } }));
vi.mock('../libraryoptionseditor/libraryoptionseditor', () => ({
    default: { embed: vi.fn().mockResolvedValue(undefined), setContentType: vi.fn(), getLibraryOptions: () => ({}) }
}));
vi.mock('../dialogHelper/dialogHelper', () => ({
    default: {
        createDialog: () => {
            const element = document.createElement('div');
            element.classList.add('dialog');
            return element;
        },
        open: element => document.body.appendChild(element),
        close: element => element.dispatchEvent(new Event('close'))
    }
}));
vi.mock('./mediaLibraryCreator.template.html', () => import('./mediaLibraryCreator.template.html?raw'));
vi.mock('../../elements/emby-button/emby-button', () => ({}));
vi.mock('../../elements/emby-button/paper-icon-button-light', () => ({}));
vi.mock('../../elements/emby-input/emby-input', () => ({}));
vi.mock('../../elements/emby-select/emby-select', () => ({}));
vi.mock('../../elements/emby-toggle/emby-toggle', () => ({}));

afterEach(() => {
    document.body.textContent = '';
    vi.clearAllMocks();
});

function createDialog() {
    const done = new MediaLibraryCreator({
        collectionTypeOptions: [ { name: 'Movies', value: 'movies' } ],
        refresh: true
    });
    const dialog = document.querySelector('.dlg-librarycreator');
    return { dialog, done };
}

function submit(dialog) {
    const select = dialog.querySelector('#selectCollectionType');
    select.value = 'movies';
    select.dispatchEvent(new Event('change'));
    dialog.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
}

it('allows the server to pick an S3 folder only when it advertises a default', async () => {
    getDrives.mockResolvedValue({ data: [ { IsDefaultMediaLocation: true, Path: '/storage/media' } ] });
    const { dialog, done } = createDialog();
    await vi.waitFor(() => expect(dialog.querySelector('.defaultMediaLocation')).not.toHaveClass('hide'));
    submit(dialog);
    expect(await done).toBe(true);
    expect(addVirtualFolder).toHaveBeenCalledWith('Movies', 'movies', true, { PathInfos: [], EnableRealtimeMonitor: false });
});

it('continues to require a folder on servers using local storage', async () => {
    getDrives.mockResolvedValue({ data: [ { Path: '/' } ] });
    const { dialog } = createDialog();
    await Promise.resolve();
    submit(dialog);
    expect(showError).toHaveBeenCalledWith({ type: 'error', text: 'PleaseAddAtLeastOneFolder' });
    expect(addVirtualFolder).not.toHaveBeenCalled();
});
