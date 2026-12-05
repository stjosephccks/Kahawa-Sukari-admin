import { useState, useEffect, useCallback } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import axios from 'axios';
import PaidMonthsStrip from '@/components/PaidMonthsStrip';
import { sendWithPaidMonthCheck, CancelledByUser } from '@/lib/paidMonthGuard';
import { ROLES } from '@/models/Admin';

export default function ZakaPaymentsPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [payments, setPayments] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [zakas, setZakas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingPayment, setEditingPayment] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterMonth, setFilterMonth] = useState('');
  const [filterYear, setFilterYear] = useState(new Date().getFullYear().toString());
  const [filterMethod, setFilterMethod] = useState('');
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 25,
    total: 0,
    pages: 0
  });

  const emptyForm = {
    zakaNumber: '',
    month: '',
    year: new Date().getFullYear(),
    paymentMethod: 'cash',
    chequeNumber: '',
    amount: '',
    notes: ''
  };
  const [formData, setFormData] = useState(emptyForm);

  const [zakaSearchTerm, setZakaSearchTerm] = useState('');
  const [zakaSearchResults, setZakaSearchResults] = useState([]);
  const [searchingZakas, setSearchingZakas] = useState(false);

  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const years = Array.from({ length: 10 }, (_, i) => new Date().getFullYear() - i);

  const PAYMENT_METHOD_LABELS = {
    mpesa: 'M-Pesa',
    cash: 'Cash',
    cheque: 'Cheque',
    bank: 'Bank',
    register: 'Register (book)'
  };

  const PAYMENT_METHOD_STYLES = {
    mpesa: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    cash: 'bg-amber-50 text-amber-700 border-amber-200',
    cheque: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    bank: 'bg-sky-50 text-sky-700 border-sky-200',
    register: 'bg-rose-50 text-rose-700 border-rose-200'
  };

  const formatAmount = (amount) =>
    amount === null || amount === undefined || amount === '' ? '-' : `KES ${Number(amount).toLocaleString()}`;

  const getReference = (payment) => {
    if (payment.paymentMethod === 'cheque') return payment.chequeNumber || '-';
    if (payment.mpesaReceipt) return payment.mpesaReceipt;
    return '-';
  };

  const fetchPayments = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams({
        page: pagination.page.toString(),
        limit: pagination.limit.toString(),
        ...(searchTerm && { search: searchTerm }),
        ...(filterMonth && { month: filterMonth }),
        ...(filterYear && { year: filterYear }),
        ...(filterMethod && { paymentMethod: filterMethod })
      });
      
      const response = await axios.get(`/api/zakapayments?${params}`);
      setPayments(response.data.payments || []);
      setSelectedIds([]); // never keep selections for rows that are no longer shown
      setPagination(prev => ({
        ...prev,
        ...response.data.pagination
      }));
      setError('');
    } catch (err) {
      setError('Failed to fetch payment records');
      console.error('Error fetching payments:', err);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.limit, searchTerm, filterMonth, filterYear, filterMethod]);

  const fetchZakas = useCallback(async () => {
    try {
      const response = await axios.get('/api/zaka?limit=1000');
      setZakas(response.data.zakas || []);
    } catch (err) {
      console.error('Error fetching zakas:', err);
    }
  }, []);

  const searchZakas = useCallback(async (searchTerm) => {
    if (!searchTerm || searchTerm.length < 2) {
      setZakaSearchResults([]);
      return;
    }

    try {
      setSearchingZakas(true);
      const response = await axios.get(`/api/zaka?search=${encodeURIComponent(searchTerm)}&limit=100`);
      setZakaSearchResults(response.data.zakas || []);
    } catch (err) {
      console.error('Error searching zakas:', err);
      setZakaSearchResults([]);
    } finally {
      setSearchingZakas(false);
    }
  }, []);

  useEffect(() => {
    if (status === 'loading') return;
    if (!session) {
      router.push('/api/auth/signin');
      return;
    }
    
    // Check if user has admin role
    const userRole = session.user?.role;
    if (userRole !== ROLES.SUPER_ADMIN && userRole !== ROLES.EDITOR) {
      router.push('/');
      return;
    }
    
    fetchPayments();
    fetchZakas();
  }, [session, status, fetchPayments, fetchZakas, router]);

  // Debounced search effect
  useEffect(() => {
    const debounceTimer = setTimeout(() => {
      if (zakaSearchTerm && zakaSearchTerm.length >= 2) {
        searchZakas(zakaSearchTerm);
      } else {
        setZakaSearchResults([]);
      }
    }, 300);

    return () => clearTimeout(debounceTimer);
  }, [zakaSearchTerm, searchZakas]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (formData.paymentMethod === 'cheque' && !formData.chequeNumber.trim()) {
      setError('Cheque number is required for cheque payments');
      return;
    }
    try {
      if (editingPayment) {
        await sendWithPaidMonthCheck('put', '/api/zakapayments', { ...formData, _id: editingPayment._id });
      } else {
        await sendWithPaidMonthCheck('post', '/api/zakapayments', formData);
      }
      
      resetForm();
      fetchPayments();
    } catch (err) {
      if (err instanceof CancelledByUser) { setError(err.message); return; }
      setError(err.response?.data?.error || 'Failed to save payment record');
    }
  };

  
  const handleSelectAll = (e) => {
    if (e.target.checked) {
      setSelectedIds(payments.map(p => p._id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleSelect = (id) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleEdit = (payment) => {
    setEditingPayment(payment);
    setFormData({
      zakaNumber: payment.zakaNumber,
      month: payment.month,
      year: payment.year,
      paymentMethod: payment.paymentMethod || 'cash',
      chequeNumber: payment.chequeNumber || '',
      amount: payment.amount ?? '',
      notes: payment.notes || ''
    });
    const member = getZakaMember(payment.zakaNumber);
    setZakaSearchTerm(member ? `${member.zakaNumber} - ${member.fullName}` : payment.zakaNumber);
    setShowForm(true);
  };

  
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(`Are you sure you want to delete ${selectedIds.length} payment(s)?`)) return;
    
    try {
      await axios.delete(`/api/zakapayments?ids=${selectedIds.join(',')}`);
      setSelectedIds([]);
      fetchPayments();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to delete payments');
    }
  };

  const handleDelete = async (id) => {
    if (!confirm('Are you sure you want to delete this payment record?')) return;
    
    try {
      await axios.delete(`/api/zakapayments?id=${id}`);
      fetchPayments();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to delete payment record');
    }
  };

  const resetForm = () => {
    setFormData(emptyForm);
    setZakaSearchTerm('');
    setEditingPayment(null);
    setShowForm(false);
  };

  const handleSearch = (e) => {
    setSearchTerm(e.target.value);
    setPagination(prev => ({ ...prev, page: 1 }));
  };

  const handlePageChange = (newPage) => {
    setPagination(prev => ({ ...prev, page: newPage }));
  };

  const getZakaMember = (zakaNumber) => {
    return zakas.find(z => z.zakaNumber === zakaNumber);
  };

  if (status === 'loading') {
    return <Layout><div className="flex justify-center p-8">Loading...</div></Layout>;
  }

  if (!session) {
    return null;
  }

  return (
    <Layout>
      <div className="p-6">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-2xl font-bold text-gray-800">Zaka Payments Management</h1>
          <div className="flex items-center gap-2">
            {selectedIds.length > 0 && (
              <button
                onClick={handleBulkDelete}
                className="bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded-lg"
              >
                Bulk Delete ({selectedIds.length})
              </button>
            )}
            <button onClick={() => setShowForm(true)}
              className="bg-blue-500 hover:bg-blue-600 text-white px-4 py-2 rounded-lg"
            >
              Record Payment
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-red-100 border border-red-400 text-red-700 px-3 py-2 rounded mb-4">
            {error}
          </div>
        )}

        {/* Filters */}
        <div className="mb-6 grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Search</label>
            <input
              type="text"
              placeholder="Search by name, zaka number, or phone number..."
              value={searchTerm}
              onChange={handleSearch}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Month</label>
            <select
              value={filterMonth}
              onChange={(e) => {
                setFilterMonth(e.target.value);
                setPagination(prev => ({ ...prev, page: 1 }));
              }}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Months</option>
              {months.map(month => (
                <option key={month} value={month}>{month}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Year</label>
            <select
              value={filterYear}
              onChange={(e) => {
                setFilterYear(e.target.value);
                setPagination(prev => ({ ...prev, page: 1 }));
              }}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            >
              {years.map(year => (
                <option key={year} value={year}>{year}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Type</label>
            <select
              value={filterMethod}
              onChange={(e) => {
                setFilterMethod(e.target.value);
                setPagination(prev => ({ ...prev, page: 1 }));
              }}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Types</option>
              <option value="mpesa">M-Pesa</option>
              <option value="cash">Cash</option>
              <option value="cheque">Cheque</option>
              <option value="bank">Bank</option>
              <option value="register">Register (book)</option>
            </select>
          </div>
        </div>

        {/* Form Modal */}
        {showForm && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white p-6 rounded-lg w-full max-w-md max-h-[90vh] overflow-y-auto">
              <h2 className="text-xl font-bold mb-4">
                {editingPayment ? 'Edit Payment' : 'Record New Payment'}
              </h2>
              <form onSubmit={handleSubmit}>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Zaka Member
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="Search by name, zaka number, or phone..."
                      value={zakaSearchTerm}
                      onChange={(e) => setZakaSearchTerm(e.target.value)}
                      onFocus={() => {
                        if (!formData.zakaNumber) setZakaSearchTerm('');
                      }}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                    />
                    {zakaSearchTerm && zakaSearchResults.length > 0 && (
                      <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg max-h-60 overflow-y-auto">
                        <div className="px-3 py-2 bg-gray-50 text-xs text-gray-600 border-b">
                          {zakaSearchResults.length} member{zakaSearchResults.length !== 1 ? 's' : ''} found
                        </div>
                        {zakaSearchResults.map(zaka => (
                          <div
                            key={zaka.zakaNumber}
                            onClick={() => {
                              setFormData({ ...formData, zakaNumber: zaka.zakaNumber });
                              setZakaSearchTerm(`${zaka.zakaNumber} - ${zaka.fullName}`);
                              setZakaSearchResults([]);
                            }}
                            className="px-3 py-2 hover:bg-gray-100 cursor-pointer border-b last:border-b-0"
                          >
                            <div className="font-medium">{zaka.zakaNumber} - {zaka.fullName}</div>
                            <div className="text-xs text-gray-500">{zaka.mobileNumber || 'No phone'}</div>
                          </div>
                        ))}
                      </div>
                    )}
                    {zakaSearchTerm && zakaSearchResults.length === 0 && !searchingZakas && (
                      <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg px-3 py-2 text-gray-500">
                        No members found
                      </div>
                    )}
                    {searchingZakas && (
                      <div className="absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg px-3 py-2 text-gray-500">
                        Searching...
                      </div>
                    )}
                  </div>
                  {formData.zakaNumber && (
                    <div className="mt-2 text-sm text-gray-600">
                      Selected: {getZakaMember(formData.zakaNumber)?.fullName || 'Unknown'}
                    </div>
                  )}
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Month
                  </label>
                  <select
                    value={formData.month}
                    onChange={(e) => setFormData({ ...formData, month: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                    required
                  >
                    <option value="">Select Month</option>
                    {months.map(month => (
                      <option key={month} value={month}>{month}</option>
                    ))}
                  </select>
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Year
                  </label>
                  <select
                    value={formData.year}
                    onChange={(e) => setFormData({ ...formData, year: parseInt(e.target.value) })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                    required
                  >
                    {years.map(year => (
                      <option key={year} value={year}>{year}</option>
                    ))}
                  </select>
                </div>
                <div className="mb-4">
                  <PaidMonthsStrip zakaNumber={formData.zakaNumber} year={formData.year} months={formData.month ? [formData.month] : []} />
                </div>
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Payment Type
                  </label>
                  <select
                    value={formData.paymentMethod}
                    onChange={(e) => setFormData({ ...formData, paymentMethod: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                    required
                  >
                    <option value="cash">Cash</option>
                    <option value="cheque">Cheque</option>
                    <option value="bank">Bank</option>
                    <option value="mpesa">M-Pesa</option>
                    {/* Only shown when editing an entry backdated from the register book */}
                    {formData.paymentMethod === 'register' && <option value="register">Register (book)</option>}
                  </select>
                </div>
                {formData.paymentMethod === 'cheque' && (
                  <div className="mb-4">
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Cheque Number
                    </label>
                    <input
                      type="text"
                      value={formData.chequeNumber}
                      onChange={(e) => setFormData({ ...formData, chequeNumber: e.target.value })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                      required
                    />
                  </div>
                )}
                <div className="mb-4">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Amount (KES, Optional)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={formData.amount}
                    onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="mb-6">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Notes (Optional)
                  </label>
                  <textarea
                    value={formData.notes}
                    onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                    rows="3"
                  />
                </div>
                <div className="flex justify-end space-x-3">
                  <button
                    type="button"
                    onClick={resetForm}
                    className="px-4 py-2 text-gray-600 border border-gray-300 rounded-md hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-600"
                  >
                    {editingPayment ? 'Update' : 'Record'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Payments Table */}
        <div className="bg-white rounded-lg shadow overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-3.5 py-3 w-10 text-left">
                  <input
                    type="checkbox"
                    aria-label="Select all payments on this page"
                    checked={payments.length > 0 && selectedIds.length === payments.length}
                    onChange={handleSelectAll}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                </th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Zaka Number</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Member Name</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Month</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Year</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Type</th>
                <th className="px-3.5 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Amount</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Reference</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Payment Date</th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {loading ? (
                <tr>
                  <td colSpan="10" className="px-3.5 py-3 text-center">
                    Loading...
                  </td>
                </tr>
              ) : payments.length === 0 ? (
                <tr>
                  <td colSpan="10" className="px-3.5 py-3 text-center text-gray-500">
                    No payment records found
                  </td>
                </tr>
              ) : (
                payments.map((payment) => (
                  <tr key={payment._id} className="hover:bg-gray-50">
                    
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm">
                      <input 
                        type="checkbox"
                        checked={selectedIds.includes(payment._id)}
                        onChange={() => handleSelect(payment._id)}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm font-medium text-gray-900">
                      {payment.zakaNumber}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm text-gray-900">
                      {payment.zakaMember?.fullName || 'Unknown'}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm text-gray-900">
                      {payment.month}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm text-gray-900">
                      {payment.year}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium border ${PAYMENT_METHOD_STYLES[payment.paymentMethod] || 'bg-gray-50 text-gray-700 border-gray-200'}`}>
                        {PAYMENT_METHOD_LABELS[payment.paymentMethod] || payment.paymentMethod || '-'}
                      </span>
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm text-gray-900 text-right">
                      {formatAmount(payment.amount)}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-xs font-mono text-gray-700">
                      {getReference(payment)}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm text-gray-500">
                      {new Date(payment.paymentDate).toLocaleDateString()}
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm font-medium">
                      <button
                        onClick={() => handleEdit(payment)}
                        className="text-blue-600 hover:text-blue-900 mr-3"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDelete(payment._id)}
                        className="text-red-600 hover:text-red-900"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {pagination.pages > 1 && (
          <div className="flex flex-col sm:flex-row justify-between items-center mt-6 gap-4">
            <div className="flex items-center gap-4">
              <div className="text-sm text-gray-700">
                Showing {((pagination.page - 1) * pagination.limit) + 1} to{' '}
                {Math.min(pagination.page * pagination.limit, pagination.total)} of{' '}
                {pagination.total} results
              </div>
              <div className="flex items-center gap-2">
                <label className="text-sm text-gray-700">Show:</label>
                <select
                  value={pagination.limit}
                  onChange={(e) => {
                    const newLimit = parseInt(e.target.value);
                    setPagination(prev => ({ ...prev, limit: newLimit, page: 1 }));
                  }}
                  className="px-2 py-1 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <span className="text-sm text-gray-700">per page</span>
              </div>
            </div>
            <div className="flex items-center space-x-2">
              <button
                onClick={() => handlePageChange(1)}
                disabled={pagination.page === 1}
                className="px-3 py-2 text-sm bg-white border border-gray-300 rounded-md disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50"
              >
                First
              </button>
              <button
                onClick={() => handlePageChange(pagination.page - 1)}
                disabled={pagination.page === 1}
                className="px-3 py-2 text-sm bg-white border border-gray-300 rounded-md disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50"
              >
                Previous
              </button>
              <button
                onClick={() => handlePageChange(pagination.page + 1)}
                disabled={pagination.page === pagination.pages}
                className="px-3 py-2 text-sm bg-white border border-gray-300 rounded-md disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50"
              >
                Next
              </button>
              <button
                onClick={() => handlePageChange(pagination.pages)}
                disabled={pagination.page === pagination.pages}
                className="px-3 py-2 text-sm bg-white border border-gray-300 rounded-md disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-50"
              >
                Last
              </button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
