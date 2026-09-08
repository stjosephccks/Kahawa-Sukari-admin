const fs = require('fs');
let content = fs.readFileSync('pages/zaka.js', 'utf8');

if (!content.includes('selectedIds')) {
  content = content.replace(
    "const [zakas, setZakas] = useState([]);",
    "const [zakas, setZakas] = useState([]);\n  const [selectedIds, setSelectedIds] = useState([]);"
  );
}

const selectFunctions = `
  const handleSelectAll = (e) => {
    if (e.target.checked) {
      setSelectedIds(zakas.map(z => z._id));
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
    "const handleEdit = (zaka) => {",
    selectFunctions + "\n  const handleEdit = (zaka) => {"
  );
}

const bulkDeleteFunc = `
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(\`Are you sure you want to delete \${selectedIds.length} member(s)?\`)) return;
    
    try {
      await axios.delete(\`/api/zaka?ids=\${selectedIds.join(',')}\`);
      setSelectedIds([]);
      fetchZakas();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to delete members');
    }
  };
`;
if (!content.includes('handleBulkDelete')) {
  content = content.replace(
    "const handleDelete = async (id) => {",
    bulkDeleteFunc + "\n  const handleDelete = async (id) => {"
  );
}

const bulkBtnRegex = /<button\s+onClick=\{\(\) => \{/;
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
          <button onClick={() => {`
  );
}

const th = `
                <th className="px-3.5 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                  <input 
                    type="checkbox" 
                    onChange={handleSelectAll} 
                    checked={zakas.length > 0 && selectedIds.length === zakas.length}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                </th>
                <th className="px-3.5 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                  Zaka Number`;
if (!content.includes('onChange={handleSelectAll}')) {
  content = content.replace(
    /<th className="px-3.5 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">\s*Zaka Number/m,
    th
  );
}

const td = `
                    <td className="px-3.5 py-3 text-sm">
                      <input 
                        type="checkbox"
                        checked={selectedIds.includes(zaka._id)}
                        onChange={() => handleSelect(zaka._id)}
                        className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                    </td>
                    <td className="px-3.5 py-3 text-sm font-medium text-gray-900">
                      {zaka.zakaNumber}`;
if (!content.includes('onChange={() => handleSelect(zaka._id)}')) {
  content = content.replace(
    /<td className="px-3.5 py-3 text-sm font-medium text-gray-900">\s*\{zaka.zakaNumber\}/m,
    td
  );
}

content = content.replace(/colSpan="5"/g, 'colSpan="6"');

fs.writeFileSync('pages/zaka.js', content);
console.log("zaka.js modified");
