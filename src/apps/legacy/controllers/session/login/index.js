import createDOMPurify from 'dompurify';
import markdownIt from 'markdown-it';

import { getBrandingOptionsQuery } from '@/apps/dashboard/features/branding/api/useBrandingOptions';
import { AppFeature } from 'constants/appFeature';
import { discoverOAuth, oauthSupported, signInOAuth } from '@/lib/oauth';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import { appHost } from 'components/apphost';
import loading from 'components/loading/loading';
import layoutManager from 'components/layoutManager';
import libraryMenu from 'scripts/libraryMenu';
import globalize from 'lib/globalize';
import Dashboard from 'utils/dashboard';
import toast from 'components/toast/toast';
import { queryClient } from '@/utils/query/queryClient';

import './login.scss';

const domPurify = createDOMPurify();
domPurify.setConfig({
    // eslint-disable-next-line @typescript-eslint/naming-convention, sonarjs/regex-complexity -- DOMPurify config option; customizes its default regex
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|callto|cid|xmpp|matrix|tg|whatsapp|signal|ircs?):|[^a-z]|[a-z+.-]+(?:[^-a-z+.:]|$))/i
});

/**
 * @param {import('@jellyfin/sdk/lib/generated-client/models/authentication-result').AuthenticationResult} result The authentication result of the logged in user.
 * @param {string} url The target URL to navigate to after login.
 */
async function onLoginSuccessful(result, url) {
    const serverId = result.ServerId;
    if (!serverId) throw new Error('serverId is required');
    // Update the state of the legacy ApiClient
    const apiClient = ServerConnections.getOrCreateApiClient(serverId);
    await apiClient.onAuthenticated(apiClient, result);
    ServerConnections.setLocalApiClient(apiClient);

    // Navigate to the target URL or the default home page
    Dashboard.navigate(url || 'home');
}

export default function (view, params) {
    function getTargetUrl() {
        if (params.url) {
            try {
                return decodeURIComponent(params.url);
            } catch (err) {
                console.warn('[LoginPage] unable to decode url param', params.url, err);
            }
        }

        return '/home';
    }

    view.querySelector('.btnSelectServer').addEventListener('click', function () {
        Dashboard.selectServer();
    });

    const oauthButton = view.querySelector('.btnOAuth');
    const pending = view.querySelector('.oauthPending');
    const cancel = view.querySelector('.btnCancelOAuth');
    const message = pending.querySelector('.oauthMessage');
    const code = pending.querySelector('.oauthCode');
    let discovery;
    let attempt;
    let grant;

    cancel.addEventListener('click', () => attempt?.abort());
    oauthButton.addEventListener('click', async () => {
        if (attempt || !grant) return;
        // eslint-disable-next-line compat/compat -- Checked by oauthSupported before enabling the button.
        const controller = new AbortController();
        attempt = controller;
        const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000);
        pending.classList.remove('hide');
        oauthButton.classList.add('hide');
        message.textContent = globalize.translate('OAuthWaiting');
        code.textContent = '';
        cancel.focus();
        try {
            const api = ServerConnections.getApi(params.serverid);
            const result = await signInOAuth(api, grant, controller.signal, (uri, userCode) => {
                message.textContent = globalize.translate('OAuthVisit', uri);
                code.textContent = userCode;
            });
            if (!controller.signal.aborted) await onLoginSuccessful(result, getTargetUrl());
        } catch {
            if (!controller.signal.aborted) toast(globalize.translate('OAuthFailed'));
        } finally {
            clearTimeout(timer);
            if (attempt === controller) {
                attempt = undefined;
                pending.classList.add('hide');
                oauthButton.classList.remove('hide');
                oauthButton.focus();
            }
        }
    });

    view.addEventListener('viewshow', function () {
        loading.show();
        libraryMenu.setTransparentMenu(true);

        if (!appHost.supports(AppFeature.MultiServer)) {
            view.querySelector('.btnSelectServer').classList.add('hide');
        }

        const api = ServerConnections.getApi(params.serverid);

        discovery?.abort();
        oauthButton.classList.add('hide');
        if (oauthSupported()) {
            discovery = new AbortController();
            const { signal } = discovery;
            discoverOAuth(api.basePath, signal).then(config => {
                if (signal.aborted) return;
                grant = config;
                oauthButton.classList.remove('hide');
                if (config.automatic) {
                    const saved = JSON.parse(sessionStorage.getItem('jellyfin.oidc.pending') || 'null');
                    if (saved?.callback || !sessionStorage.getItem('jellyfin.oidc.attempted')) {
                        oauthButton.click();
                    }
                }
            }).catch(() => {
                if (!signal.aborted) toast(globalize.translate('OAuthFailed'));
            }).finally(() => loading.hide());
        } else {
            loading.hide();
            toast(globalize.translate('OAuthFailed'));
        }

        queryClient.query(getBrandingOptionsQuery(api)).then(options => {
            const loginDisclaimer = view.querySelector('.loginDisclaimer');

            // eslint-disable-next-line sonarjs/disabled-auto-escaping
            loginDisclaimer.innerHTML = domPurify.sanitize(markdownIt({ html: true }).render(options.LoginDisclaimer || ''));

            for (const elem of loginDisclaimer.querySelectorAll('a')) {
                elem.rel = 'noopener noreferrer';
                elem.target = '_blank';
                elem.classList.add('button-link');
                elem.setAttribute('is', 'emby-linkbutton');

                if (layoutManager.tv) {
                    // Disable links navigation on TV
                    elem.tabIndex = -1;
                }
            }
        });
    });
    view.addEventListener('viewhide', function () {
        discovery?.abort();
        attempt?.abort();
        attempt = undefined;
        grant = undefined;
        pending.classList.add('hide');
        libraryMenu.setTransparentMenu(false);
    });
}
