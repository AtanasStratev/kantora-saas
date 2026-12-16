import { describe, expect, it } from 'vitest';
import { child, children, parseXml, textAt } from './xml-tree';

describe('parseXml', () => {
  it('reads elements, namespaces, attributes, entities and CDATA', () => {
    const r = parseXml(
      `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
       <!-- a comment -->
       <p:Doc xmlns:p="urn:a" xmlns="urn:b"><Amt Ccy='EUR'>1.50</Amt><T>A &amp; B &#1041;&#x411;</T>
         <C><![CDATA[<raw> & text]]></C><E/></p:Doc>`,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.root.name).toBe('Doc');
    expect(r.root.ns).toBe('urn:a');
    expect(child(r.root, 'Amt')?.ns).toBe('urn:b');
    expect(child(r.root, 'Amt')?.attrs.Ccy).toBe('EUR');
    expect(textAt(r.root, 'T')).toBe('A & B ББ');
    expect(textAt(r.root, 'C')).toBe('<raw> & text');
    expect(children(r.root, 'E')).toHaveLength(1);
  });

  it('refuses a DOCTYPE, so no entity is ever resolved', () => {
    const r = parseXml('<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><d>&x;</d>');
    expect(r).toEqual({ ok: false, error: expect.stringContaining('DOCTYPE') });
  });

  it('refuses unknown entities, broken nesting and a second root', () => {
    expect(parseXml('<a>&x;</a>').ok).toBe(false);
    expect(parseXml('<a>R & D</a>').ok).toBe(false);
    expect(parseXml('<a><b></a></b>').ok).toBe(false);
    expect(parseXml('<a></a><b/>').ok).toBe(false);
    expect(parseXml('<a>').ok).toBe(false);
    expect(parseXml('<x:a/>').ok).toBe(false);
    expect(parseXml('just text').ok).toBe(false);
  });

  it('limits the depth', () => {
    expect(parseXml('<a>'.repeat(100) + '</a>'.repeat(100)).ok).toBe(false);
  });
});
