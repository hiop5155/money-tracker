import React from 'react';
import { Repeat, Plus, Edit, Trash2, Loader2 } from 'lucide-react';
import { getCalcUrl } from '../../utils/calcUrl';

import { usePlan } from '../../context/PlanContext';
import { useTranslation } from '../../i18n';

const RecurringView = ({
    isDark,
    recurringRules,
    onAddRule,
    onEditRule,
    onDeleteRule,
    deletingId,
}) => {
    const { t } = useTranslation();
    // A rule is expired once its end date is before today (local date);
    // a rule ending today is still active.
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const isExpired = (rule) => Boolean(rule.endDate) && String(rule.endDate).slice(0, 10) < todayStr;
    // 方案權限直接由金流模組取得
    const { isPro, userPlan, openUpgradeModal } = usePlan();
    return (
        <div className="w-full flex flex-col gap-4 animate-in fade-in duration-150 md:h-full md:overflow-hidden">
            {/* Fixed Header */}
            <div className={`flex-none p-4 rounded-xl shadow-sm flex justify-between items-center shrink-0 ${isDark ? 'bg-slate-800' : 'bg-white'}`}>
                <h3 className={`font-bold flex items-center gap-2 ${isDark ? 'text-slate-200' : 'text-gray-800'}`}>
                    <Repeat className="w-5 h-5" /> {t('recurring.title')}
                </h3>
                <button
                    onClick={onAddRule}
                    className="bg-blue-600 text-white px-3 py-1.5 rounded-lg hover:bg-blue-700 text-sm flex items-center gap-1"
                >
                    <Plus className="w-4 h-4" /> {t('recurring.addRule')}
                </button>
            </div>

            {/* Scrollable List */}
            <div className={`space-y-3 pb-32 shrink-0 md:min-h-0 md:flex-1 md:overflow-y-auto custom-scrollbar rounded-xl shadow-sm ${isDark ? 'bg-slate-800' : 'bg-white'}`}>
                <div className="space-y-4">
                    {recurringRules.length === 0 ? (
                        <p className={`text-center py-8 ${isDark ? 'text-slate-500' : 'text-gray-400'}`}>{t('recurring.empty')}</p>
                    ) : (
                        recurringRules.map((rule) => {
                            const expired = isExpired(rule);
                            return (
                            <div
                                key={rule._id}
                                className={`p-4 rounded-lg border ${expired ? (isDark ? 'bg-slate-800/60 border-slate-700 border-dashed' : 'bg-gray-100 border-gray-200 border-dashed') : (isDark ? 'bg-slate-700/50 border-slate-600' : 'bg-gray-50 border-gray-100')}`}
                            >
                                <div className="flex justify-between items-start">
                                    <div className={expired ? 'opacity-55 grayscale' : ''}>
                                        <div className="flex items-center gap-2 mb-1">
                                            <span className={`font-bold text-lg ${expired ? (isDark ? 'text-slate-400' : 'text-gray-500') : (isDark ? 'text-slate-200' : 'text-gray-800')}`}>{rule.title}</span>
                                            <span
                                                className={`text-xs px-2 py-0.5 rounded-full ${expired ? (isDark ? 'bg-slate-700 text-slate-400' : 'bg-gray-200 text-gray-500') : (rule.frequency === 'monthly' ? 'bg-green-100 text-green-700' : 'bg-purple-100 text-purple-700')}`}
                                            >
                                                {rule.frequency === 'monthly' ? t('recurring.monthly') : t('recurring.yearly')}
                                            </span>
                                            {expired && (
                                                <span className={`text-xs px-2 py-0.5 rounded-full ${isDark ? 'bg-slate-700 text-slate-300' : 'bg-gray-300 text-gray-600'}`}>
                                                    {t('recurring.expired')}
                                                </span>
                                            )}
                                        </div>
                                        <p className={`text-sm mb-2 ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                                            ${rule.amount} · {rule.category}
                                        </p>
                                        <p className="text-xs text-gray-400">
                                            {new Date(rule.startDate).toLocaleDateString()} ~ {new Date(rule.endDate).toLocaleDateString()}
                                        </p>
                                    </div>
                                    <div className="flex gap-2">
                                        <button onClick={() => onEditRule(rule)} className="p-2 text-gray-400 hover:text-blue-500 transition-colors">
                                            <Edit className="w-4 h-4" />
                                        </button>
                                        <button
                                            onClick={() => onDeleteRule(rule._id)}
                                            className="p-2 text-gray-400 hover:text-red-500 transition-colors"
                                        >
                                            {deletingId === rule._id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                                        </button>
                                    </div>
                                </div>
                            </div>
                            );
                        })
                    )}
                </div>
            </div>

            {/* Footer */}
            <footer className="text-center py-8 border-t border-gray-200 dark:border-slate-700 mt-2 shrink-0">
                <div className="flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm mb-4">
                    <a href="/" className={`hover:text-blue-500 transition-colors ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                        {t('footer.appName')}
                    </a>
                    <a href={getCalcUrl()} className={`hover:text-blue-500 transition-colors ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                        {t('footer.calcTool')}
                    </a>
                    <a href="/blog/" className={`hover:text-blue-500 transition-colors ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                        {t('footer.knowledge')}
                    </a>
                    <a href="/blog/privacy.html" className={`hover:text-blue-500 transition-colors ${isDark ? 'text-slate-400' : 'text-gray-500'}`}>
                        {t('footer.privacy')}
                    </a>
                </div>
                <div className={`text-xs ${isDark ? 'text-slate-500' : 'text-gray-400'}`}>
                    {t('footer.copyright', { year: new Date().getFullYear() })}
                </div>
            </footer>
        </div>
    );
};

export default RecurringView;
