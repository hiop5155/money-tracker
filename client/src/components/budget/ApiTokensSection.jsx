import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, Copy, Check, Ban, Loader2 } from 'lucide-react';
import { API_URL } from '../../config';
import { useTranslation } from '../../i18n';

// Personal API token management. The plaintext token is shown once right
// after creation and is never stored in the browser; only its prefix and
// metadata are listed afterwards.
const ApiTokensSection = ({ isDark, authToken }) => {
    const { t } = useTranslation();
    const [tokens, setTokens] = useState([]);
    const [loading, setLoading] = useState(true);
    const [creating, setCreating] = useState(false);
    const [revokingId, setRevokingId] = useState(null);
    const [confirmRevokeId, setConfirmRevokeId] = useState(null);
    const [newName, setNewName] = useState('');
    const [createdToken, setCreatedToken] = useState(null);
    const [copied, setCopied] = useState(false);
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

    const loadTokens = useCallback(async () => {
        if (!authToken) {
            setLoading(false);
            return;
        }
        try {
            const data = await request('/api-tokens');
            setTokens(data.tokens || []);
            setError('');
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [authToken, request]);

    useEffect(() => {
        loadTokens();
    }, [loadTokens]);

    const handleCreate = async () => {
        setCreating(true);
        setError('');
        try {
            const data = await request('/api-tokens', {
                method: 'POST',
                body: JSON.stringify({ name: newName.trim() || 'API Token' }),
            });
            setCreatedToken(data.token);
            setCopied(false);
            setNewName('');
            await loadTokens();
        } catch (err) {
            setError(err.message);
        } finally {
            setCreating(false);
        }
    };

    const handleCopy = async () => {
        if (!createdToken) return;
        try {
            await navigator.clipboard.writeText(createdToken);
            setCopied(true);
            return;
        } catch {
            // Clipboard API unavailable or denied; fall back to a temp textarea.
        }
        const textarea = document.createElement('textarea');
        textarea.value = createdToken;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        let copiedOk = false;
        try {
            copiedOk = document.execCommand('copy');
        } catch {
            copiedOk = false;
        }
        document.body.removeChild(textarea);
        setCopied(copiedOk);
        if (!copiedOk) setError(t('settings.apiTokenCopyFailed'));
    };

    const handleRevoke = async (id) => {
        setRevokingId(id);
        setError('');
        try {
            await request(`/api-tokens/${id}`, { method: 'DELETE' });
            setConfirmRevokeId(null);
            await loadTokens();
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

    const cardClass = `p-5 rounded-2xl border shadow-sm ${isDark ? 'bg-slate-800 border-slate-700' : 'bg-white border-gray-200'}`;
    const inputClass = `flex-1 min-w-0 px-3 py-2 rounded-xl text-xs border outline-none focus:ring-2 focus:ring-blue-500/40 ${
        isDark ? 'bg-slate-700 border-slate-600 text-slate-100 placeholder:text-slate-400' : 'bg-gray-50 border-gray-200 text-gray-800 placeholder:text-gray-400'
    }`;

    return (
        <div className={cardClass}>
            <div className="space-y-1 mb-4">
                <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-blue-500" />
                    <h3 className="font-bold text-sm">{t('settings.apiTokensTitle')}</h3>
                </div>
                <p className={`text-xs ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>{t('settings.apiTokensDesc')}</p>
            </div>

            {error && (
                <p className="mb-3 text-xs text-red-500 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">{error}</p>
            )}

            {createdToken && (
                <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                    <p className="text-xs font-medium text-amber-600 dark:text-amber-400">{t('settings.apiTokenShownOnce')}</p>
                    <div className="flex items-center gap-2">
                        <code className={`flex-1 min-w-0 break-all text-[11px] px-2 py-1.5 rounded-lg ${isDark ? 'bg-slate-900 text-slate-100' : 'bg-white text-gray-800'}`}>
                            {createdToken}
                        </code>
                        <button
                            onClick={handleCopy}
                            className="shrink-0 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 active:scale-[0.97] transition-colors cursor-pointer"
                        >
                            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            <span>{copied ? t('settings.apiTokenCopied') : t('settings.apiTokenCopy')}</span>
                        </button>
                    </div>
                    <button
                        onClick={() => setCreatedToken(null)}
                        className={`text-[11px] underline ${isDark ? 'text-slate-400' : 'text-gray-500'}`}
                    >
                        {t('settings.apiTokenDismiss')}
                    </button>
                </div>
            )}

            <div className="flex items-center gap-2 mb-4">
                <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && !creating && handleCreate()}
                    placeholder={t('settings.apiTokenNamePlaceholder')}
                    maxLength={100}
                    className={inputClass}
                />
                <button
                    onClick={handleCreate}
                    disabled={creating}
                    className="shrink-0 px-3 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 active:scale-[0.97] transition-colors cursor-pointer"
                >
                    {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                    <span>{t('settings.apiTokenCreate')}</span>
                </button>
            </div>

            {loading ? (
                <p className={`text-xs flex items-center gap-1.5 ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> {t('settings.apiTokensLoading')}
                </p>
            ) : tokens.length === 0 ? (
                <p className={`text-xs ${isDark ? 'text-slate-500' : 'text-gray-400'}`}>{t('settings.apiTokensEmpty')}</p>
            ) : (
                <ul className="space-y-2">
                    {tokens.map((token) => {
                        const revoked = Boolean(token.revoked_at);
                        return (
                            <li
                                key={token.id}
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
                                        {token.name}
                                        {revoked && (
                                            <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-gray-300 text-gray-600 dark:bg-slate-700 dark:text-slate-300">
                                                {t('settings.apiTokenRevoked')}
                                            </span>
                                        )}
                                    </p>
                                    <p className={`text-[11px] mt-0.5 ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                                        <code>{token.prefix}…</code>
                                        {' · '}
                                        {t('settings.apiTokenCreatedAt')}: {formatDate(token.created_at)}
                                        {' · '}
                                        {t('settings.apiTokenLastUsedAt')}: {token.last_used_at ? formatDate(token.last_used_at) : t('settings.apiTokenNeverUsed')}
                                    </p>
                                </div>
                                {!revoked &&
                                    (confirmRevokeId === token.id ? (
                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <button
                                                onClick={() => handleRevoke(token.id)}
                                                disabled={revokingId === token.id}
                                                className="px-2.5 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-lg text-[11px] font-semibold active:scale-[0.97] transition-colors cursor-pointer"
                                            >
                                                {revokingId === token.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('settings.apiTokenRevokeConfirm')}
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
                                            onClick={() => setConfirmRevokeId(token.id)}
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

export default ApiTokensSection;
