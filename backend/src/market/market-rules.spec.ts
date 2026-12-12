import {
  cleanVariants,
  isReservedSlug,
  newOrderCode,
  normalizeTiktok,
  orderMessage,
  slugify,
  whatsappOrderLink,
} from './market-rules';

describe('market rules', () => {
  it('turns a shop name into a link', () => {
    expect(slugify('Mode & Beauté Lomé')).toBe('mode-beaute-lome');
    expect(slugify('  GEORGINS STYLE!! ')).toBe('georgins-style');
    expect(slugify('A')).toMatch(/^a-\d{3}$/);
    expect(slugify('x'.repeat(60))).toHaveLength(40);
  });

  it('keeps reserved links for Viewzo', () => {
    expect(isReservedSlug('admin')).toBe(true);
    expect(isReservedSlug('viewzo-officiel')).toBe(true);
    expect(isReservedSlug('ma-boutique')).toBe(false);
  });

  it('makes codes that are not misheard', () => {
    for (let i = 0; i < 50; i++) {
      expect(newOrderCode()).toMatch(/^VZ[2-9A-HJ-NP-Z]{5}$/);
    }
  });

  it('prepares the WhatsApp message', () => {
    const msg = orderMessage({
      code: 'VZABCDE',
      name: 'Robe',
      variant: 'Taille : M',
      quantity: 2,
      unitPrice: 7500,
    });
    expect(msg).toContain('VZABCDE');
    expect(msg).toContain('2 × Robe (Taille : M)');
    expect(msg).toContain('Total : 15 000 FCFA');
    expect(whatsappOrderLink('+228 90 00 00 01', 'a b')).toBe(
      'https://wa.me/22890000001?text=a%20b',
    );
  });

  it('cleans variants and TikTok names', () => {
    expect(
      cleanVariants([
        { name: ' Taille ', values: ['S', ' M ', 'M', ''] },
        { name: 'Vide', values: [' '] },
      ]),
    ).toEqual([{ name: 'Taille', values: ['S', 'M'] }]);
    expect(normalizeTiktok('@ma.boutique')).toBe('ma.boutique');
    expect(normalizeTiktok('  ')).toBeNull();
  });
});
