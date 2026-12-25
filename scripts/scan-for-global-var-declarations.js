#!/usr/bin/env node
/** Scan JS files for undeclared global variable declarations */
const fs = require('fs');

// Main function wrapped at end
function scanProject(projectPath) {
    try {
        const content = fs.readFileSync(projectPath, 'utf8');
        const globals = new Set();
        
        // Match common global patterns
        const pattern = /(?:var|let|const)\s+([a-zA-Z_$][a-zA-Z0-9_]*)/g;
        
        let match;
        while ((match = pattern.exec(content)) !== null) {
            globals.add(match[1]);
        }
        
        return Array.from(globals);
    } catch (err) {
        console.error('Error reading file:', err.message);
        return [];
    }
}

// Process command line arguments or default to current directory
const projectDir = process.argv[2] || '.';

try {
    const files = fs.readdirSync(projectDir);
    const allGlobals = new Set();
    
    files.forEach(file => {
        if (file.endsWith('.js') || file.endsWith('.mjs')) {
            try {
                const globals = scanProject(fs.path.join(projectDir, file));
                globals.forEach(g => allGlobals.add(g));
            } catch (e) {
                // Skip binary or read-only files
            }
        }
    });
    
    console.log(JSON.stringify({
        totalGlobals: allGlobals.size,
        globals: Array.from(allGlobals).slice(0, 50),
        timestamp: new Date().toISOString()
    }, null, 2));
} catch (err) {
    console.error('Error scanning project:', err.message);
    process.exit(1);
}