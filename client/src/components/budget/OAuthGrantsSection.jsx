import React, { useCallback, useEffect, useState } from 'react';
import { PlugZap, Ban, Loader2 } from 'lucide-react';
import { API_URL } from '../../config';
import { useTranslation } from '../../i18n';

// Connected apps: OAuth grants issued to MCP clients (Claude.ai, ChatGPT,
// ...). Revoking a grant immediately invalidates its access and refresh
// tokens. Personal API tokens are managed separately in ApiTokensSection.
const OAuthGrantsSection = ({ isDark, authToken }) => {
    const { t } = useTranslation();
    const [grants, setGrants] = useState([]);
    const [loading, setLoading] = useState(true);
    const [revokingId, setRevokingId] = useState(null);
    const [confirmRevokeId, setConfirmRevokeId] = useState(null);
    const [error, setError] = useState('');

    const request = useCallback(
        async (endpoint, options = {}) => {
            const res = await fetch(`${API_URL}${endpoint}`, {
                ...options,
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${authToken}`,
                    ...options.headers,
                },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            return data;
        },
        [authToken]
    );

    const loadGrants = useCallback(async () => {
        if (!authToken) {
            setLoading(false);
            return;
        }
        try {
            const data = await request('/oauth/grants');
            setGrants(data.grants || []);
            setError('');
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [authToken, request]);

    useEffect(() => {
        loadGrants();
    }, [loadGrants]);

    const handleRevoke = async (id) => {
        setRevokingId(id);
        setError('');
        try {
            await request(`/oauth/grants/${id}`, { method: 'DELETE' });
            setConfirmRevokeId(null);
            await loadGrants();
        } catch (err) {
            setError(err.message);
        } finally {
            setRevokingId(null);
        }
    };

    const formatDate = (value) => {
        if (!value) return '-';
        const date = new Date(String(value).replace(' ', 'T') + (String(value).includes('T') ? '' : 'Z'));
        return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
    };

    const scopeLabel = (scopes) =>
        String(scopes || '')
            .split(/\s+/)
            .filter(Boolean)
            .map((scope) => (scope === 'ledger:write' ? t('settings.oauthScopeWrite') : t('settings.oauthScopeRead')))
            .join(' · ');

    const cardClass = `p-5 rounded-2xl border shadow-sm ${isDark ? 'bg-slate-800 border-slate-700' : 'bg-white border-gray-200'}`;

    return (
        <div className={cardClass}>
            <div className="space-y-1 mb-4">
                <div className="flex items-center gap-2">
                    <PlugZap className="w-4 h-4 text-blue-500" />
                    <h3 className="font-bold text-sm">{t('settings.oauthGrantsTitle')}</h3>
                </div>
                <p className={`text-xs ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>{t('settings.oauthGrantsDesc')}</p>
            </div>

            {error && (
                <p className="mb-3 text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">{error}</p>
            )}

            {loading ? (
                <p className={`text-xs flex items-center gap-1.5 ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> {t('settings.apiTokensLoading')}
                </p>
            ) : grants.length === 0 ? (
                <p className={`text-xs ${isDark ? 'text-slate-500' : 'text-gray-400'}`}>{t('settings.oauthGrantsEmpty')}</p>
            ) : (
                <ul className="space-y-2">
                    {grants.map((grant) => {
                        const revoked = Boolean(grant.revoked_at);
                        return (
                            <li
                                key={grant.id}
                                className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${
                                    revoked
                                        ? isDark
                                            ? 'border-slate-700 bg-slate-800/60 opacity-55'
                                            : 'border-gray-200 bg-gray-100 opacity-60'
                                        : isDark
                                          ? 'border-slate-600 bg-slate-700/50'
                                          : 'border-gray-100 bg-gray-50'
                                }`}
                            >
                                <div className="min-w-0">
                                    <p className="text-xs font-semibold truncate">
                                        {grant.client_name || 'MCP Client'}
                                        {revoked && (
                                            <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-gray-300 text-gray-600 dark:bg-slate-700 dark:text-slate-300">
                                                {t('settings.apiTokenRevoked')}
                                            </span>
                                        )}
                                    </p>
                                    <p className={`text-[11px] mt-0.5 ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                                        {scopeLabel(grant.scopes)}
                                        {' · '}
                                        {t('settings.apiTokenCreatedAt')}: {formatDate(grant.created_at)}
                                        {' · '}
                                        {t('settings.apiTokenLastUsedAt')}: {grant.last_used_at ? formatDate(grant.last_used_at) : t('settings.apiTokenNeverUsed')}
                                    </p>
                                </div>
                                {!revoked &&
                                    (confirmRevokeId === grant.id ? (
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <button
                                                onClick={() => handleRevoke(grant.id)}
                                                disabled={revokingId === grant.id}
                                                className="px-2.5 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-lg text-[11px] font-semibold active:scale-[0.97] transition-colors cursor-pointer"
                                            >
                                                {revokingId === grant.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('settings.apiTokenRevokeConfirm')}
                                            </button>
                                            <button
                                                onClick={() => setConfirmRevokeId(null)}
                                                className={`px-2.5 py-1.5 border rounded-lg text-[11px] active:scale-[0.97] transition-colors cursor-pointer ${
                                                    isDark ? 'border-slate-600 text-slate-300 hover:bg-slate-700' : 'border-gray-300 text-gray-600 hover:bg-gray-100'
                                                }`}
                                            >
                                                {t('common.cancel')}
                                            </button>
                                        </div>
                                    ) : (
                                        <button
                                            onClick={() => setConfirmRevokeId(grant.id)}
                                            className="shrink-0 px-2.5 py-1.5 text-[11px] text-red-500/80 hover:text-red-600 hover:bg-red-500/10 rounded-lg flex items-center gap-1 active:scale-[0.97] transition-colors cursor-pointer"
                                        >
                                            <Ban className="w-3.5 h-3.5" />
                                            <span>{t('settings.apiTokenRevoke')}</span>
                                        </button>
                                    ))}
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
};

export default OAuthGrantsSection;
