import Layout from "@/components/Layout";
import axios from "axios";
import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import PaidMonthsStrip from "@/components/PaidMonthsStrip";
import { sendWithPaidMonthCheck, CancelledByUser } from "@/lib/paidMonthGuard";
import { looksLikeNotZaka } from "@/lib/utils/notZakaRef";

// M-Pesa TransTime "20260929134600" -> "29 Sep 2026, 13:46"
const formatTransTime = (t) => {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(t || ''));
    if (!m) return t || '-';
    const mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][parseInt(m[2], 10) - 1];
    return `${parseInt(m[3], 10)} ${mon} ${m[1]}, ${m[4]}:${m[5]}`;
};

export default function UnmatchedMpesa() {
    const [payments, setPayments] = useState([]);
    const [showProcessModal, setShowProcessModal] = useState(false);
    const [processingPayment, setProcessingPayment] = useState(null);
    const [processedFilter, setProcessedFilter] = useState('');
    const [searchTerm, setSearchTerm] = useState('');
    const [refFilter, setRefFilter] = useState('');
    const [paybillFilter, setPaybillFilter] = useState('');
    // Debounced copies of the text inputs, so we don't query on every keystroke
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [debouncedRef, setDebouncedRef] = useState('');
    const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, pages: 0 });
    const { canPublish, canDelete } = useAuth();
    const [selectedIds, setSelectedIds] = useState([]);
    const [copiedPhone, setCopiedPhone] = useState(null);
    const [submitting, setSubmitting] = useState(false);
    const [callbackIssues, setCallbackIssues] = useState(0);
    const [recovering, setRecovering] = useState(false);
    const viewingArchived = processedFilter === 'archived';

    const [formData, setFormData] = useState({
        assignedZakaNumber: '',
        assignedMonth: new Date().toLocaleString('default', { month: 'long' }),
        assignedYear: new Date().getFullYear(),
        sendSms: true
    });

    useEffect(() => {
        const timer = setTimeout(() => {
            if (searchTerm.trim() !== debouncedSearch || refFilter.trim() !== debouncedRef) {
                setDebouncedSearch(searchTerm.trim());
                setDebouncedRef(refFilter.trim());
                setPagination(prev => ({ ...prev, page: 1 }));
            }
        }, 400);
        return () => clearTimeout(timer);
    }, [searchTerm, refFilter]);

    useEffect(() => {
        setSelectedIds([]);
        loadPayments();
    }, [pagination.page, processedFilter, paybillFilter, debouncedSearch, debouncedRef]);

    function loadPayments() {
        axios.get('/api/unmatched-mpesa', {
            params: {
                page: pagination.page,
                limit: pagination.limit,
                ...(viewingArchived
                    ? { archived: 'true' }
                    : { manuallyProcessed: processedFilter }),
                ...(paybillFilter && { paybillSource: paybillFilter }),
                ...(debouncedSearch && { search: debouncedSearch }),
                ...(debouncedRef && { ref: debouncedRef })
            }
        }).then(response => {
            setPayments(response.data.payments);
            setPagination(response.data.pagination);
            setCallbackIssues(response.data.callbackIssues || 0);
        }).catch(error => {
            console.error('Error loading unmatched payments:', error);
        });
    }

    function clearFilters() {
        setSearchTerm('');
        setRefFilter('');
        setPaybillFilter('');
        setProcessedFilter('');
        setDebouncedSearch('');
        setDebouncedRef('');
        setPagination(prev => ({ ...prev, page: 1 }));
    }

    const hasFilters = searchTerm || refFilter || paybillFilter || processedFilter;

    function toggleSelectAll() {
        const visiblePayments = payments;
        if (selectedIds.length === visiblePayments.length && visiblePayments.length > 0) {
            setSelectedIds([]);
        } else {
            setSelectedIds(visiblePayments.map(p => p._id));
        }
    }

    function toggleSelectRow(id) {
        if (selectedIds.includes(id)) {
            setSelectedIds(selectedIds.filter(i => i !== id));
        } else {
            setSelectedIds([...selectedIds, id]);
        }
    }

    async function handleBulkArchive() {
        if (selectedIds.length === 0) return;
        if (!confirm(`Archive ${selectedIds.length} selected payment(s)? They will be hidden from this list but can be restored from "Status: Archived".`)) return;
        try {
            await axios.delete('/api/unmatched-mpesa?ids=' + selectedIds.join(','));
            setSelectedIds([]);
            loadPayments();
        } catch (error) {
            console.error('Error archiving payments:', error);
            alert(error.response?.data?.error || 'Failed to archive selected payments');
        }
    }

    async function handleRestore(ids) {
        if (ids.length === 0) return;
        try {
            await axios.post('/api/unmatched-mpesa', { action: 'restore', ids });
            setSelectedIds([]);
            loadPayments();
        } catch (error) {
            console.error('Error restoring payments:', error);
            alert(error.response?.data?.error || 'Failed to restore payments');
        }
    }

    async function handleRecoverCallbacks() {
        if (recovering) return;
        setRecovering(true);
        try {
            const { data } = await axios.post('/api/unmatched-mpesa', { action: 'recoverCallbacks' });
            alert(`Checked ${data.checked}: ${data.movedToUnmatched} added to this list, ${data.alreadyRecorded} were already recorded` +
                (data.errors ? `, ${data.errors} need manual checking (see Vercel logs)` : '') + '.');
            loadPayments();
        } catch (error) {
            console.error('Error recovering callbacks:', error);
            alert(error.response?.data?.error || 'Recovery failed');
        } finally {
            setRecovering(false);
        }
    }

    function handleProcess(payment) {
        setProcessingPayment(payment);
        // No month in the reference: default to the month the member PAID in (not today's month)
        const paid = /^(\d{4})(\d{2})/.exec(String(payment.transTime || ''));
        const paidMonth = paid ? new Date(Date.UTC(+paid[1], +paid[2] - 1, 15)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }) : null;
        setFormData({
            assignedZakaNumber: payment.parsedZakaNumber || payment.billRefNumber || '',
            assignedMonth: (payment.parsedMonths && payment.parsedMonths.length > 0)
                ? payment.parsedMonths.join(', ')
                : (payment.parsedMonth || paidMonth || new Date().toLocaleString('en-US', { month: 'long' })),
            assignedYear: payment.parsedYear || (paid ? +paid[1] : new Date().getFullYear()),
            // A payer thanked by text when they paid (website, no zaka number) does not get a second text on processing
            sendSms: payment.payPage?.smsStatus !== 'sent' && !looksLikeNotZaka(payment.billRefNumber)
        });
        setShowProcessModal(true);
    }

    async function handleSubmitProcess(e) {
        e.preventDefault();
        if (submitting) return; // ignore double-clicks
        setSubmitting(true);
        try {
            await sendWithPaidMonthCheck('post', '/api/unmatched-mpesa', {
                _id: processingPayment._id,
                ...formData
            });
            setShowProcessModal(false);
            loadPayments();
        } catch (error) {
            if (error instanceof CancelledByUser) return; // admin chose to fix the month; keep the form open
            console.error('Error processing payment:', error);
            alert(error.response?.data?.error || 'Failed to process payment');
            if (error.response?.status === 409) {
                setShowProcessModal(false);
                loadPayments();
            }
        } finally {
            setSubmitting(false);
        }
    }

    async function handleArchive(id) {
        if (!confirm('Archive this payment? It will be hidden from this list but can be restored from "Status: Archived".')) return;
        try {
            await axios.delete('/api/unmatched-mpesa?id=' + id);
            loadPayments();
        } catch (error) {
            console.error('Error archiving payment:', error);
            alert(error.response?.data?.error || 'Failed to archive payment');
        }
    }

    function handleCopyPhone(phone) {
        navigator.clipboard.writeText(phone);
        setCopiedPhone(phone);
        setTimeout(() => setCopiedPhone(null), 2000);
    }

    function formatPhoneDisplay(phone) {
        if (!phone) return '-';
        if (phone.length > 15) {
            return `${phone.substring(0, 10)}...${phone.substring(phone.length - 4)}`;
        }
        return phone;
    }

    function getPaybillSourceBadge(source) {
        const styles = {
            'Parish': 'bg-emerald-50 text-emerald-700 border-emerald-200',
            'Outstation': 'bg-indigo-50 text-indigo-700 border-indigo-200',
            'Unknown': 'bg-slate-50 text-slate-700 border-slate-200'
        };
        return styles[source] || 'bg-slate-50 text-slate-700 border-slate-200';
    }

    const displayedPayments = payments;
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 
                   'July', 'August', 'September', 'October', 'November', 'December'];
    const years = Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i);

    return (
        <Layout>
            <div className="w-full px-2 sm:px-3.5 py-3">
                {/* Header Title & Bulk Action Bar */}
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4 bg-white p-4 rounded-xl border border-gray-200 shadow-xs">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-3">
                            Unmatched M-Pesa Payments
                            <span className="bg-indigo-100 text-indigo-800 text-xs font-semibold px-2.5 py-0.5 rounded-full">
                                {pagination.total || 0} Total
                            </span>
                        </h1>
                        <p className="text-xs text-gray-500 mt-1">Review and process incoming payments that could not be matched automatically.</p>
                    </div>
                    {selectedIds.length > 0 && canDelete && (
                        viewingArchived ? (
                            <button
                                onClick={() => handleRestore(selectedIds)}
                                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-semibold shadow-sm transition-all"
                            >
                                Restore Selected ({selectedIds.length})
                            </button>
                        ) : (
                            <button
                                onClick={handleBulkArchive}
                                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold shadow-sm transition-all"
                            >
                                Archive Selected ({selectedIds.length})
                            </button>
                        )
                    )}
                </div>

                {callbackIssues > 0 && (
                    <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50 border border-amber-300 text-amber-900 px-4 py-3 rounded-xl text-sm">
                        <span>
                            <strong>{callbackIssues}</strong> M-Pesa confirmation{callbackIssues !== 1 ? 's' : ''} from Safaricom did not finish processing.
                            Recover {callbackIssues !== 1 ? 'them' : 'it'} so no payment is missed.
                        </span>
                        {canPublish && (
                            <button
                                onClick={handleRecoverCallbacks}
                                disabled={recovering}
                                className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold whitespace-nowrap"
                            >
                                {recovering ? 'Recovering...' : 'Recover now'}
                            </button>
                        )}
                    </div>
                )}

                {/* Search & Filter Toolbar */}
                <div className="mb-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                    <div className="flex flex-col sm:flex-row gap-3 sm:items-center flex-1 flex-wrap">
                        <div className="relative flex-1 min-w-[220px] max-w-md">
                            <input
                                type="text"
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                placeholder="Search Trans ID, Phone, Ref #, or Reason..."
                                className="w-full pl-9 pr-4 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
                            />
                            <svg className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                            </svg>
                        </div>
                        <input
                            type="text"
                            value={refFilter}
                            onChange={(e) => setRefFilter(e.target.value)}
                            placeholder="Ref # (e.g. 569)"
                            aria-label="Filter by Ref #"
                            className="w-full sm:w-44 px-3.5 py-2 text-sm border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                        />
                        <select
                            value={paybillFilter}
                            onChange={(e) => { setPaybillFilter(e.target.value); setPagination(prev => ({ ...prev, page: 1 })); }}
                            aria-label="Filter by paybill"
                            className="px-3.5 py-2 text-sm border border-gray-300 rounded-lg bg-white font-medium text-gray-700 shadow-xs focus:ring-2 focus:ring-indigo-500"
                        >
                            <option value="">Paybill: All</option>
                            <option value="Parish">Paybill: Parish</option>
                            <option value="Outstation">Paybill: Outstation</option>
                            <option value="Unknown">Paybill: Unknown</option>
                        </select>
                        <select
                            value={processedFilter}
                            onChange={(e) => { setProcessedFilter(e.target.value); setPagination(prev => ({ ...prev, page: 1 })); }}
                            className="px-3.5 py-2 text-sm border border-gray-300 rounded-lg bg-white font-medium text-gray-700 shadow-xs focus:ring-2 focus:ring-indigo-500"
                        >
                            <option value="">Status: All</option>
                            <option value="false">Status: Unprocessed</option>
                            <option value="true">Status: Processed</option>
                            <option value="archived">Status: Archived</option>
                        </select>
                        {hasFilters && (
                            <button
                                type="button"
                                onClick={clearFilters}
                                className="px-3 py-2 text-sm text-gray-600 hover:text-gray-900 underline"
                            >
                                Clear filters
                            </button>
                        )}
                    </div>
                </div>

                {/* Main Full-Width Table */}
                <div className="bg-white border border-gray-200 rounded-xl shadow-xs overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="bg-gray-50 border-b border-gray-200 text-xs font-semibold text-gray-600 uppercase tracking-wider">
                                    <th className="px-3 py-3 w-10 text-center">
                                        <input
                                            type="checkbox"
                                            checked={displayedPayments.length > 0 && selectedIds.length === displayedPayments.length}
                                            onChange={toggleSelectAll}
                                            className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded cursor-pointer"
                                        />
                                    </th>
                                    <th className="px-3.5 py-3 whitespace-nowrap">Date</th>
                                    <th className="px-3.5 py-3 whitespace-nowrap">Trans ID</th>
                                    <th className="px-3.5 py-3 whitespace-nowrap">Amount</th>
                                    <th className="px-3.5 py-3">Phone</th>
                                    <th className="px-3.5 py-3">Ref #</th>
                                    <th className="px-3.5 py-3 whitespace-nowrap">Paybill</th>
                                    <th className="px-3.5 py-3 whitespace-nowrap">Status</th>
                                    <th className="px-3.5 py-3 min-w-[200px]">Reason</th>
                                    <th className="px-3.5 py-3 text-right whitespace-nowrap">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100 text-sm">
                                {displayedPayments.length === 0 ? (
                                    <tr>
                                        <td colSpan="10" className="text-center py-10 text-gray-500">
                                            No unmatched payments found.
                                        </td>
                                    </tr>
                                ) : (
                                    displayedPayments.map(payment => (
                                        <tr key={payment._id} className={`transition-colors hover:bg-gray-50/80 ${selectedIds.includes(payment._id) ? 'bg-indigo-50/60' : ''}`}>
                                            <td className="px-3 py-3 text-center">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedIds.includes(payment._id)}
                                                    onChange={() => toggleSelectRow(payment._id)}
                                                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded cursor-pointer"
                                                />
                                            </td>
                                            <td className="px-3.5 py-3 whitespace-nowrap text-xs text-gray-600 font-mono">
                                                {new Date(payment.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                                            </td>
                                            <td className="px-3.5 py-3 whitespace-nowrap font-mono font-medium text-gray-900 text-xs">
                                                {payment.transID}
                                            </td>
                                            <td className="px-3.5 py-3 whitespace-nowrap font-semibold text-gray-900 text-xs">
                                                KES {payment.transAmount.toLocaleString()}
                                            </td>
                                            <td className="px-3.5 py-3 text-xs font-mono text-gray-700">
                                                <div className="flex items-center gap-1.5" title={payment.msisdn}>
                                                    <span>{formatPhoneDisplay(payment.msisdn)}</span>
                                                    {payment.msisdn && (
                                                        <button
                                                            onClick={() => handleCopyPhone(payment.msisdn)}
                                                            className="text-gray-400 hover:text-indigo-600 transition-colors p-0.5"
                                                            title={copiedPhone === payment.msisdn ? "Copied!" : "Copy full phone number"}
                                                        >
                                                            {copiedPhone === payment.msisdn ? (
                                                                <span className="text-[10px] text-emerald-600 font-sans font-bold">✓</span>
                                                            ) : (
                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                                                </svg>
                                                            )}
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="px-3.5 py-3 text-xs font-semibold text-gray-800">
                                                {payment.billRefNumber || '-'}
                                                {payment.payPage && (
                                                    <span className="block mt-0.5 text-[11px] font-medium text-indigo-700" title="Typed on the website pay page">
                                                        {payment.payPage.noZaka ? 'Name entered: ' : 'Paid on the website for: '}{payment.payPage.name}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-3.5 py-3 whitespace-nowrap">
                                                <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${getPaybillSourceBadge(payment.paybillSource)}`}>
                                                    {payment.paybillSource}
                                                </span>
                                            </td>
                                            <td className="px-3.5 py-3 whitespace-nowrap">
                                                {payment.archived ? (
                                                    <span className="px-2 py-0.5 bg-gray-100 text-gray-600 border border-gray-300 rounded-full text-xs font-medium" title={payment.archivedBy ? `Archived by ${payment.archivedBy}` : undefined}>
                                                        Archived
                                                    </span>
                                                ) : payment.manuallyProcessed ? (
                                                    <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full text-xs font-medium">
                                                        Processed
                                                    </span>
                                                ) : (
                                                    <span className="px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-200 rounded-full text-xs font-medium">
                                                        Unprocessed
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-3.5 py-3 text-xs text-gray-600 max-w-xs truncate" title={payment.reason}>
                                                {payment.reason}
                                            </td>
                                            <td className="px-3.5 py-3 text-right whitespace-nowrap">
                                                <div className="flex items-center justify-end gap-1.5">
                                                    {!payment.manuallyProcessed && !payment.archived && canPublish && (
                                                        <button
                                                            onClick={() => handleProcess(payment)}
                                                            className="px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-2xs transition-colors"
                                                        >
                                                            Process
                                                        </button>
                                                    )}
                                                    {canDelete && (payment.archived ? (
                                                        <button
                                                            onClick={() => handleRestore([payment._id])}
                                                            className="px-2.5 py-1 rounded-md text-xs font-medium bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 transition-colors"
                                                        >
                                                            Restore
                                                        </button>
                                                    ) : (
                                                        <button
                                                            onClick={() => handleArchive(payment._id)}
                                                            className="px-2.5 py-1 rounded-md text-xs font-medium bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 transition-colors"
                                                        >
                                                            Archive
                                                        </button>
                                                    ))}
                                                </div>
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>

                {pagination.pages > 1 && (
                    <div className="mt-4 flex justify-between items-center bg-white p-3 rounded-xl border border-gray-200 shadow-xs">
                        <span className="text-xs text-gray-500">
                            Page {pagination.page} of {pagination.pages} ({pagination.total} records)
                        </span>
                        <div className="flex gap-1.5">
                            {[...Array(pagination.pages)].map((_, i) => (
                                <button
                                    key={i}
                                    onClick={() => setPagination({...pagination, page: i + 1})}
                                    className={`px-3 py-1 text-xs rounded-md font-medium transition-colors ${
                                        pagination.page === i + 1
                                            ? 'bg-indigo-600 text-white shadow-2xs'
                                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                                    }`}
                                >
                                    {i + 1}
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {showProcessModal && (
                    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
                        <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-6 border border-gray-100 animate-in fade-in zoom-in duration-150">
                            <h2 className="text-lg font-bold text-gray-900 mb-3">Process Unmatched Payment</h2>
                            <div className="mb-4 p-3.5 bg-slate-50 rounded-lg text-xs space-y-1 border border-slate-200">
                                <p><strong>Trans ID:</strong> <span className="font-mono">{processingPayment.transID}</span></p>
                                <p><strong>Amount:</strong> KES {processingPayment.transAmount.toLocaleString()}</p>
                                <p><strong>Phone:</strong> <span className="font-mono">{processingPayment.msisdn}</span></p>
                                <p><strong>Ref #:</strong> {processingPayment.billRefNumber || 'N/A'}</p>
                                {processingPayment.payPage?.smsStatus === 'sent' && (
                                    <p className="text-emerald-700"><strong>Thank-you text:</strong> already sent when they paid, so processing will not text them again.</p>
                                )}
                                {looksLikeNotZaka(processingPayment.billRefNumber) && (
                                    <p className="text-amber-700"><strong>Looks like sadaka / another collection,</strong> not zaka. The SMS box starts unticked.</p>
                                )}
                                {processingPayment.payPage && (
                                    <p className="text-indigo-700"><strong>{processingPayment.payPage.noZaka ? 'Name entered on the website:' : 'Paid on the website for:'}</strong> {processingPayment.payPage.name}</p>
                                )}
                                <p><strong>Paid on:</strong> {formatTransTime(processingPayment.transTime)}</p>
                            </div>
                            <form onSubmit={handleSubmitProcess}>
                                <div className="space-y-3.5 text-xs">
                                    <div>
                                        <label className="block font-semibold text-gray-700 mb-1">Zaka Number</label>
                                        <input
                                            type="text"
                                            required
                                            value={formData.assignedZakaNumber}
                                            onChange={(e) => setFormData({...formData, assignedZakaNumber: e.target.value})}
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500"
                                            placeholder="e.g. 0435"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-semibold text-gray-700 mb-1">Month(s)</label>
                                        <input
                                            type="text"
                                            required
                                            value={formData.assignedMonth}
                                            onChange={(e) => setFormData({...formData, assignedMonth: e.target.value})}
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500"
                                            placeholder="e.g. August, September"
                                        />
                                        <p className="text-[10px] text-gray-500 mt-1">Separate multiple months with commas (e.g. August, September)</p>
                                    </div>
                                    <PaidMonthsStrip
                                        zakaNumber={formData.assignedZakaNumber}
                                        year={formData.assignedYear}
                                        months={String(formData.assignedMonth || '').split(',')}
                                    />
                                    <div>
                                        <label className="block font-semibold text-gray-700 mb-1">Year</label>
                                        <select
                                            required
                                            value={formData.assignedYear}
                                            onChange={(e) => setFormData({...formData, assignedYear: parseInt(e.target.value)})}
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500"
                                        >
                                            {years.map(year => (
                                                <option key={year} value={year}>{year}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <label className="flex items-start gap-2.5 p-3 rounded-lg border border-gray-200 bg-gray-50 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={formData.sendSms}
                                            onChange={(e) => setFormData({...formData, sendSms: e.target.checked})}
                                            className="mt-0.5 h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                                        />
                                        <span>
                                            <span className="block font-semibold text-gray-700">Send confirmation SMS to the member</span>
                                            <span className="block text-[10px] text-gray-500 mt-0.5">
                                                Untick when recording old payments the member was already told about.
                                            </span>
                                        </span>
                                    </label>
                                </div>
                                <div className="flex justify-end gap-2 mt-6">
                                    <button
                                        type="button"
                                        onClick={() => setShowProcessModal(false)}
                                        className="px-4 py-2 bg-gray-100 text-gray-700 text-xs font-semibold rounded-lg hover:bg-gray-200 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={submitting}
                                        className="px-4 py-2 bg-indigo-600 text-white text-xs font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed shadow-sm transition-colors"
                                    >
                                        {submitting ? 'Processing...' : (formData.sendSms ? 'Process & Send SMS' : 'Process (no SMS)')}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )}
            </div>
        </Layout>
    );
}

