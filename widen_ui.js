const fs = require('fs');
const path = require('path');

const dir = 'pages';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));

files.forEach(file => {
  const filePath = path.join(dir, file);
  let content = fs.readFileSync(filePath, 'utf8');
  
  // Replace max-w-XX with w-full
  content = content.replace(/\bmax-w-[2-7]xl\b/g, 'w-full');
  
  // Compact table cells padding
  content = content.replace(/px-5\s+py-5/g, 'px-3.5 py-3');
  content = content.replace(/px-6\s+py-4/g, 'px-3.5 py-3');
  content = content.replace(/px-4\s+py-3/g, 'px-3 py-2');
  
  // Also fix components/Layout.js just in case it restricts width
  const layoutPath = 'components/Layout.js';
  if (fs.existsSync(layoutPath)) {
     let layoutContent = fs.readFileSync(layoutPath, 'utf8');
     layoutContent = layoutContent.replace(/max-w-[2-7]xl/g, 'w-full');
     // Ensure flex-grow has min-w-0 for scrolling
     if (!layoutContent.includes('min-w-0')) {
       layoutContent = layoutContent.replace(/className="flex-grow p-4"/g, 'className="flex-grow p-4 min-w-0 overflow-x-auto"');
     }
     fs.writeFileSync(layoutPath, layoutContent);
  }

  fs.writeFileSync(filePath, content);
});
console.log('UI width and paddings updated.');
