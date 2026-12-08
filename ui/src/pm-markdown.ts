import { Schema, Node as PMNode } from 'prosemirror-model';
import { schema as basicSchema } from 'prosemirror-schema-basic';
import { addListNodes } from 'prosemirror-schema-list';

/**
 * The rich text editor's markdown dialect: a hand-written parser and
 * serializer over the basic schema plus lists. Pure, so it can be tested
 * without a DOM.
 */
const listNodes = addListNodes(basicSchema.spec.nodes, 'paragraph block*', 'block');

export const richTextSchema = new Schema({
  // `bullet` keeps a bullet item's marker and the space after it ('- ', '* ',
  // '-\t'), so the item serializes back to the markdown it was parsed from.
  nodes: listNodes.update('list_item', {
    ...listNodes.get('list_item'),
    attrs: { bullet: { default: '- ' } },
  }),
  marks: basicSchema.spec.marks,
});

/** Markdown serialized from a doc, with the character maps between the two. */
export interface Serialized {
  markdown: string;
  pmToMd: Map<number, number>;
  mdToPm: Map<number, number>;
}

type Maps = Pick<Serialized, 'pmToMd' | 'mdToPm'>;

export function markdownToDoc(text: string): PMNode {
  if (!text) {
    return richTextSchema.node('doc', null, [richTextSchema.node('paragraph')]);
  }

  // Parse lines and group consecutive list items
  const lines = text.split('\n');
  const nodes: PMNode[] = [];
  let i = 0;
  
  while (i < lines.length) {
    const line = lines[i];
    let handled = false;
    
    if (!line) {
      // Empty line = empty paragraph
      nodes.push(richTextSchema.node('paragraph'));
      i += 1;
    } else {
      // Check for heading. Heading and ordered list markers take a literal space,
      // the only separator the serializer writes back.
      const headingMatch = line.match(/^(#{1,6}) (.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const content = richTextSchema.text(headingMatch[2]);
        nodes.push(richTextSchema.node('heading', { level }, content));
        i += 1;
        handled = true;
      }
      
      // Check for blockquote - group consecutive lines
      if (!handled) {
        const quoteMatch = line.match(/^>\s?(.*)$/);
        if (quoteMatch) {
          const paragraphs: PMNode[] = [];
          while (i < lines.length) {
            const itemMatch = lines[i].match(/^>\s?(.*)$/);
            if (!itemMatch) break;
            const content = parseInlineFormatting(itemMatch[1]);
            paragraphs.push(richTextSchema.node('paragraph', null, content));
            i += 1;
          }
          nodes.push(richTextSchema.node('blockquote', null, paragraphs));
          handled = true;
        }
      }
      
      // Check for bullet list - group consecutive items
      if (!handled) {
        const bulletMatch = line.match(/^[-*]\s(.+)$/);
        if (bulletMatch) {
          const listItems: PMNode[] = [];
          while (i < lines.length) {
            const itemMatch = lines[i].match(/^[-*]\s(.+)$/);
            if (!itemMatch) break;
            const content = parseInlineFormatting(itemMatch[1]);
            listItems.push(richTextSchema.node('list_item', { bullet: lines[i].slice(0, 2) }, [
              richTextSchema.node('paragraph', null, content)
            ]));
            i += 1;
          }
          nodes.push(richTextSchema.node('bullet_list', null, listItems));
          handled = true;
        }
      }
      
      // Check for ordered list - group consecutive items
      if (!handled) {
        const orderedMatch = line.match(/^(\d+)\. (.+)$/);
        if (orderedMatch) {
          const listItems: PMNode[] = [];
          const startOrder = parseInt(orderedMatch[1], 10);
          while (i < lines.length) {
            const itemMatch = lines[i].match(/^\d+\. (.+)$/);
            if (!itemMatch) break;
            const content = parseInlineFormatting(itemMatch[1]);
            listItems.push(richTextSchema.node('list_item', null, [
              richTextSchema.node('paragraph', null, content)
            ]));
            i += 1;
          }
          nodes.push(richTextSchema.node('ordered_list', { order: startOrder }, listItems));
          handled = true;
        }
      }
      
      // Check for standalone image on its own line
      if (!handled) {
        const imageMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
        if (imageMatch) {
          const alt = imageMatch[1];
          const src = imageMatch[2];
          // Images are inline nodes, so wrap them in a paragraph
          const imageNode = richTextSchema.node('image', { src, alt, title: alt });
          nodes.push(richTextSchema.node('paragraph', null, [imageNode]));
          i += 1;
          handled = true;
        }
      }
      
      // Regular paragraph
      if (!handled) {
        const content = parseInlineFormatting(line);
        nodes.push(richTextSchema.node('paragraph', null, content));
        i += 1;
      }
    }
  }

  return richTextSchema.node('doc', null, nodes);
}

function parseInlineFormatting(text: string): PMNode[] | undefined {
  if (!text) return undefined;
  
  const nodes: PMNode[] = [];
  let i = 0;
  
  while (i < text.length) {
    let handled = false;
    
    // Check for images ![alt](src)
    if (!handled && text[i] === '!' && text[i + 1] === '[') {
      const closeBracket = text.indexOf(']', i + 2);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const alt = text.substring(i + 2, closeBracket);
          const src = text.substring(closeBracket + 2, closeParen);
          nodes.push(richTextSchema.node('image', { src, alt, title: alt }));
          i = closeParen + 1;
          handled = true;
        }
      }
    }
    
    // Check for links [text](url)
    if (!handled && text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      // An empty span would make an empty text node, which ProseMirror refuses;
      // these guards leave such spans as plain text.
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const linkText = text.substring(i + 1, closeBracket);
          const href = text.substring(closeBracket + 2, closeParen);
          const mark = richTextSchema.marks.link.create({ href });
          nodes.push(richTextSchema.text(linkText, [mark]));
          i = closeParen + 1;
          handled = true;
        }
      }
    }
    
    // Check for bold+italic (*** or ***)
    if (!handled && text.substring(i, i + 3) === '***') {
      const end = text.indexOf('***', i + 3);
      if (end > i + 3) {
        const content = text.substring(i + 3, end);
        const marks = [richTextSchema.marks.strong.create(), richTextSchema.marks.em.create()];
        nodes.push(richTextSchema.text(content, marks));
        i = end + 3;
        handled = true;
      }
    }
    
    // Check for bold (** or **)
    if (!handled && text.substring(i, i + 2) === '**') {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        const content = text.substring(i + 2, end);
        const mark = richTextSchema.marks.strong.create();
        nodes.push(richTextSchema.text(content, [mark]));
        i = end + 2;
        handled = true;
      }
    }
    
    // Check for italic (* or *)
    if (!handled && text[i] === '*') {
      const end = text.indexOf('*', i + 1);
      if (end !== -1 && text[end - 1] !== '*' && (end === i + 1 || text[i + 1] !== '*')) {
        const content = text.substring(i + 1, end);
        const mark = richTextSchema.marks.em.create();
        nodes.push(richTextSchema.text(content, [mark]));
        i = end + 1;
        handled = true;
      }
    }
    
    // Check for code (` or `)
    if (!handled && text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        const content = text.substring(i + 1, end);
        const mark = richTextSchema.marks.code.create();
        nodes.push(richTextSchema.text(content, [mark]));
        i = end + 1;
        handled = true;
      }
    }
    
    // Plain text - collect until next special character
    if (!handled) {
      let plainEnd = i + 1;
      while (plainEnd < text.length && text[plainEnd] !== '*' && text[plainEnd] !== '`' && text[plainEnd] !== '[') {
        plainEnd += 1;
      }
      nodes.push(richTextSchema.text(text.substring(i, plainEnd)));
      i = plainEnd;
    }
  }
  
  return nodes.length > 0 ? nodes : undefined;
}

/**
 * Whether `text` comes back unchanged through parse and serialize. Where it
 * does not, the editor's diff would rewrite markdown the user never touched.
 */
export function roundTrips(text: string): boolean {
  return docToMarkdown(markdownToDoc(text)).markdown === text;
}

export function docToMarkdown(doc: PMNode): Serialized {
  // Custom serialization: use single newlines between paragraphs, not double
  const lines: string[] = [];
  
  doc.forEach((node) => {
    if (node.type.name === 'paragraph') {
      // Serialize the paragraph content to markdown (for bold, italic, etc.)
      let text = '';
      node.forEach((child) => {
        if (child.type.name === 'image') {
          // Handle images within paragraphs
          const alt = child.attrs.alt || '';
          const src = child.attrs.src || '';
          text += `![${alt}](${src})`;
        } else if (child.isText) {
          let prefix = '';
          let suffix = '';
          
          // Check for link mark first
          const linkMark = child.marks.find(m => m.type.name === 'link');
          if (linkMark) {
            // Link format: [text](url)
            prefix = '[';
            suffix = `](${linkMark.attrs.href})`;
          }
          
          // Check for both strong and em marks (bold + italic)
          const hasStrong = child.marks.some(m => m.type.name === 'strong');
          const hasEm = child.marks.some(m => m.type.name === 'em');
          const hasCode = child.marks.some(m => m.type.name === 'code');
          
          if (hasStrong && hasEm) {
            // Both bold and italic = ***
            prefix += '***';
            suffix = '***' + suffix;
          } else if (hasStrong) {
            // Just bold = **
            prefix += '**';
            suffix = '**' + suffix;
          } else if (hasEm) {
            // Just italic = *
            prefix += '*';
            suffix = '*' + suffix;
          } else if (hasCode) {
            // Code = `
            prefix += '`';
            suffix = '`' + suffix;
          }
          
          text += prefix + (child.text || '') + suffix;
        }
      });
      lines.push(text); // Empty string for empty paragraphs
    } else if (node.type.name === 'heading') {
      const level = node.attrs.level || 1;
      const hashes = '#'.repeat(level);
      // Serialize heading content with inline formatting
      let text = '';
      node.forEach((child) => {
        if (child.isText) {
          let prefix = '';
          let suffix = '';
          
          // Check for link mark first
          const linkMark = child.marks.find(m => m.type.name === 'link');
          if (linkMark) {
            prefix = '[';
            suffix = `](${linkMark.attrs.href})`;
          }
          
          const hasStrong = child.marks.some(m => m.type.name === 'strong');
          const hasEm = child.marks.some(m => m.type.name === 'em');
          const hasCode = child.marks.some(m => m.type.name === 'code');
          
          if (hasStrong && hasEm) {
            prefix += '***';
            suffix = '***' + suffix;
          } else if (hasStrong) {
            prefix += '**';
            suffix = '**' + suffix;
          } else if (hasEm) {
            prefix += '*';
            suffix = '*' + suffix;
          } else if (hasCode) {
            prefix += '`';
            suffix = '`' + suffix;
          }
          
          text += prefix + (child.text || '') + suffix;
        }
      });
      lines.push(`${hashes} ${text}`);
    } else if (node.type.name === 'blockquote') {
      // Blockquote: serialize each paragraph on its own line with >
      node.forEach((child) => {
        if (child.type.name === 'paragraph') {
          let text = '';
          child.forEach((textNode) => {
            if (textNode.isText) {
              let prefix = '';
              let suffix = '';
              
              // Check for link mark first
              const linkMark = textNode.marks.find(m => m.type.name === 'link');
              if (linkMark) {
                prefix = '[';
                suffix = `](${linkMark.attrs.href})`;
              }
              
              const hasStrong = textNode.marks.some(m => m.type.name === 'strong');
              const hasEm = textNode.marks.some(m => m.type.name === 'em');
              const hasCode = textNode.marks.some(m => m.type.name === 'code');
              
              if (hasStrong && hasEm) {
                prefix += '***';
                suffix = '***' + suffix;
              } else if (hasStrong) {
                prefix += '**';
                suffix = '**' + suffix;
              } else if (hasEm) {
                prefix += '*';
                suffix = '*' + suffix;
              } else if (hasCode) {
                prefix += '`';
                suffix = '`' + suffix;
              }
              
              text += prefix + (textNode.text || '') + suffix;
            }
          });
          lines.push(`> ${text}`);
        }
      });
    } else if (node.type.name === 'bullet_list') {
      // Bullet list: each item on its own line with -
      node.forEach((listItem) => {
        if (listItem.type.name === 'list_item') {
          // Serialize the paragraph content inside the list item
          let itemText = '';
          listItem.descendants((child) => {
            if (child.isText) {
              let prefix = '';
              let suffix = '';
              
              // Check for link mark first
              const linkMark = child.marks.find(m => m.type.name === 'link');
              if (linkMark) {
                prefix = '[';
                suffix = `](${linkMark.attrs.href})`;
              }
              
              const hasStrong = child.marks.some(m => m.type.name === 'strong');
              const hasEm = child.marks.some(m => m.type.name === 'em');
              const hasCode = child.marks.some(m => m.type.name === 'code');
              
              if (hasStrong && hasEm) {
                prefix += '***';
                suffix = '***' + suffix;
              } else if (hasStrong) {
                prefix += '**';
                suffix = '**' + suffix;
              } else if (hasEm) {
                prefix += '*';
                suffix = '*' + suffix;
              } else if (hasCode) {
                prefix += '`';
                suffix = '`' + suffix;
              }
              
              itemText += prefix + (child.text || '') + suffix;
            }
          });
          lines.push(`${listItem.attrs.bullet}${itemText}`);
        }
      });
    } else if (node.type.name === 'ordered_list') {
      // Ordered list: each item on its own line with number
      // A pasted <ol start="abc"> has no finite order; 0 is a real start.
      let itemNum: number = Number.isFinite(node.attrs.order) ? node.attrs.order : 1;
      node.forEach((listItem) => {
        if (listItem.type.name === 'list_item') {
          // Serialize the paragraph content inside the list item
          let itemText = '';
          listItem.descendants((child) => {
            if (child.isText) {
              let prefix = '';
              let suffix = '';
              
              // Check for link mark first
              const linkMark = child.marks.find(m => m.type.name === 'link');
              if (linkMark) {
                prefix = '[';
                suffix = `](${linkMark.attrs.href})`;
              }
              
              child.marks.forEach((mark) => {
                if (mark.type.name === 'strong') {
                  prefix += '**';
                  suffix = '**' + suffix;
                } else if (mark.type.name === 'em') {
                  prefix += '*';
                  suffix = '*' + suffix;
                } else if (mark.type.name === 'code') {
                  prefix += '`';
                  suffix = '`' + suffix;
                }
              });
              itemText += prefix + (child.text || '') + suffix;
            }
          });
          lines.push(`${itemNum}. ${itemText}`);
          itemNum += 1;
        }
      });
    } else {
      // Fallback for other node types
      lines.push(node.textContent);
    }
  });
  
  const markdown = lines.join('\n');
  
  // Build position mapping by walking the doc and the markdown in parallel
  return { markdown, ...buildPositionMaps(doc, markdown) };
}

function buildPositionMaps(doc: PMNode, markdown: string): Maps {
  const maps: Maps = { pmToMd: new Map(), mdToPm: new Map() };
  
  // Walk through the document and match it to the markdown string
  let markdownIndex = 0;
  
  doc.forEach((node, offset) => {
    const nodeStart = offset;
    
    if (node.type.name === 'heading') {
      const level = node.attrs.level || 1;
      const prefix = '#'.repeat(level) + ' ';
      markdownIndex += prefix.length; // Skip "# " or "## " etc.
      
      mapTextContent(maps, node, nodeStart + 1, markdown, markdownIndex);
      markdownIndex = lineEnd(markdown, markdownIndex);
      
    } else if (node.type.name === 'blockquote') {
      // Each paragraph is a line of its own: "> text"
      node.forEach((child, childOffset, index) => {
        if (child.type.name === 'paragraph') {
          if (index > 0 && markdown[markdownIndex] === '\n') markdownIndex += 1;
          markdownIndex += 2; // Skip "> "
          mapTextContent(maps, child, nodeStart + childOffset + 2, markdown, markdownIndex);
          markdownIndex = lineEnd(markdown, markdownIndex);
        }
      });
      
    } else if (node.type.name === 'bullet_list') {
      node.forEach((listItem, listItemOffset) => {
        if (listItem.type.name === 'list_item') {
          markdownIndex += 2; // Skip "- "
          
          // List item contains a paragraph
          listItem.forEach((child, childOffset) => {
            if (child.type.name === 'paragraph') {
              // PM position = nodeStart (bullet_list) + listItemOffset (list_item) + childOffset (paragraph) + 3
              // +1 for bullet_list open, +1 for list_item open, +1 for paragraph open
              const pmPos = nodeStart + listItemOffset + childOffset + 3;
              mapTextContent(maps, child, pmPos, markdown, markdownIndex);
              markdownIndex = lineEnd(markdown, markdownIndex);
            }
          });
          
          // Account for newline after list item
          if (markdownIndex < markdown.length && markdown[markdownIndex] === '\n') {
            markdownIndex += 1;
          }
        }
      });
      return; // Already handled newline
      
    } else if (node.type.name === 'ordered_list') {
      let itemNum: number = Number.isFinite(node.attrs.order) ? node.attrs.order : 1; // as the serializer numbers them
      node.forEach((listItem, listItemOffset) => {
        if (listItem.type.name === 'list_item') {
          const prefix = `${itemNum}. `;
          markdownIndex += prefix.length; // Skip "1. " or "2. " etc.
          
          // List item contains a paragraph
          listItem.forEach((child, childOffset) => {
            if (child.type.name === 'paragraph') {
              const pmPos = nodeStart + listItemOffset + childOffset + 3;
              mapTextContent(maps, child, pmPos, markdown, markdownIndex);
              markdownIndex = lineEnd(markdown, markdownIndex);
            }
          });
          
          // Account for newline after list item
          if (markdownIndex < markdown.length && markdown[markdownIndex] === '\n') {
            markdownIndex += 1;
          }
          
          itemNum += 1;
        }
      });
      return; // Already handled newline
      
    } else if (node.type.name === 'paragraph') {
      const startIndex = markdownIndex;
      mapTextContent(maps, node, nodeStart + 1, markdown, markdownIndex);
      // Find how much markdown we consumed by looking at the next newline or end
      const lineEnd = markdown.indexOf('\n', startIndex);
      if (lineEnd !== -1) {
        markdownIndex = lineEnd;
      } else {
        markdownIndex = markdown.length;
      }
    }
    
    // Account for newline after this node
    if (markdownIndex < markdown.length && markdown[markdownIndex] === '\n') {
      markdownIndex += 1;
    }
  });

  return maps;
}

/** Where the line holding `from` ends: its newline, or the end of the text. Markup makes a line longer than its text. */
function lineEnd(markdown: string, from: number): number {
  const at = markdown.indexOf('\n', from);
  return at === -1 ? markdown.length : at;
}

function mapTextContent(maps: Maps, node: PMNode, pmStart: number, markdown: string, mdStart: number) {
  let markdownIndex = mdStart;
  
  node.descendants((child, pos) => {
    if (child.type.name === 'image') {
      // Handle inline images within paragraphs
      const pmPos = pmStart + pos;
      const alt = child.attrs.alt || '';
      const src = child.attrs.src || '';
      const imageMarkdown = `![${alt}](${src})`;
      
      // Map the image node to its markdown position
      maps.pmToMd.set(pmPos, markdownIndex);
      maps.mdToPm.set(markdownIndex, pmPos);
      
      // Skip the entire image markdown
      markdownIndex += imageMarkdown.length;
      
      return false; // Don't descend into image node
    }
    
    if (child.isText && child.text) {
      const pmPos = pmStart + pos;
      
      // Check for link mark to skip link syntax
      const linkMark = child.marks.find(m => m.type.name === 'link');
      if (linkMark) {
        // Skip opening bracket [
        while (markdownIndex < markdown.length && markdown[markdownIndex] === '[') {
          markdownIndex += 1;
        }
      }
      
      // Determine how many formatting characters to skip based on marks
      let openingChars = 0;
      const hasStrong = child.marks.some(m => m.type.name === 'strong');
      const hasEm = child.marks.some(m => m.type.name === 'em');
      const hasCode = child.marks.some(m => m.type.name === 'code');
      
      if (hasCode) {
        openingChars += 1; // `
      }
      if (hasStrong && hasEm) {
        openingChars += 3; // ***
      } else if (hasStrong) {
        openingChars += 2; // **
      } else if (hasEm) {
        openingChars += 1; // *
      }
      
      // Skip opening formatting characters
      markdownIndex += openingChars;
      
      // Map each content character
      for (let i = 0; i < child.text.length; i += 1) {
        const charPmPos = pmPos + i;
        const char = child.text[i];
        
        // Find this character in the markdown
        if (markdownIndex < markdown.length && markdown[markdownIndex] === char) {
          maps.pmToMd.set(charPmPos, markdownIndex);
          maps.mdToPm.set(markdownIndex, charPmPos);
          markdownIndex += 1;
        } else {
          // Character mismatch - position mapping is broken, stop mapping this node
          break;
        }
      }
      
      // Skip closing formatting characters
      markdownIndex += openingChars;
      
      // Skip closing link syntax if present
      if (linkMark) {
        // Skip ](url)
        while (markdownIndex < markdown.length && 
               (markdown[markdownIndex] === ']' || markdown[markdownIndex] === '(' ||
                markdown[markdownIndex] === ')' || 
                (markdownIndex > 0 && markdown[markdownIndex - 1] === ']' && markdown[markdownIndex] !== '('))) {
          if (markdown[markdownIndex] === ')') {
            markdownIndex += 1;
            break;
          }
          markdownIndex += 1;
        }
      }
    }
    return true;
  });
}