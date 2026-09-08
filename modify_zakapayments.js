const fs = require('fs');
let content = fs.readFileSync('pages/zakapayments.js', 'utf8');

// 1. Add selectedIds state
if (!content.includes('selectedIds')) {
  content = content.replace(
    "const [payments, setPayments] = useState([]);",
    "const [payments, setPayments] = useState([]);\n  const [selectedIds, setSelectedIds] = useState([]);"
  );
}

// 2. Add handleSelectAll and handleSelect functions
const selectFunctions = `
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
`;
if (!content.includes('handleSelectAll')) {
  content = content.replace(
    "const handleEdit = (payment) => {",
    selectFunctions + "\n  const handleEdit = (payment) => {"
  );
}

// 3. Add handleBulkDelete
const bulkDeleteFunc = `
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(\`Are you sure you want to delete \${selectedIds.length} payment(s)?\`)) return;
    
    try {
      await axios.delete(\`/api/zakapayments?ids=\${selectedIds.join(',')}\`);
      setSelectedIds([]);
      fetchPayments();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to delete payments');
    }
  };
`;
if (!content.includes('handleBulkDelete')) {
  content = content.replace(
    "const handleDelete = async (id) => {",
    bulkDeleteFunc + "\n  const handleDelete = async (id) => {"
  );
}

// 4. Add Bulk Delete button next to Record Payment
const bulkBtnRegex = /<button\s+onClick=\{\(\) => setShowForm\(true\)\}/;
if (!content.includes('handleBulkDelete}')) {
  content = content.replace(
    bulkBtnRegex,
    `{selectedIds.length > 0 && (
            <button
              onClick={handleBulkDelete}
              className="bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded-lg mr-2"
            >
              Bulk Delete ({selectedIds.length})
            </button>
          )}
          <button onClick={() => setShowForm(true)}`
  );
}

// 5. Add header checkbox
const th = `
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 tracking-wider">
                  <input 
                    type="checkbox" 
                    onChange={handleSelectAll} 
                    checked={payments.length > 0 && selectedIds.length === payments.length}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                </th>
                <th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Zaka Number`;
if (!content.includes('onChange={handleSelectAll}')) {
  content = content.replace(
    /<th className="px-3.5 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">\s*Zaka Number/m,
    th
  );
}

// 6. Add row checkbox
const td = `
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm">
                      <input 
                        type="checkbox"
                        checked={selectedIds.includes(payment._id)}
                        onChange={() => handleSelect(payment._id)}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                    </td>
                    <td className="px-3.5 py-3 whitespace-nowrap text-sm font-medium text-gray-900">
                      {payment.zakaNumber}`;
if (!content.includes('onChange={() => handleSelect(payment._id)}')) {
  content = content.replace(
    /<td className="px-3.5 py-3 whitespace-nowrap text-sm font-medium text-gray-900">\s*\{payment.zakaNumber\}/m,
    td
  );
}

// Fix colSpan
content = content.replace(/colSpan="6"/g, 'colSpan="7"');

fs.writeFileSync('pages/zakapayments.js', content);
console.log("zakapayments.js modified");
