import type { CSSProperties } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { spacing } from '@actual-app/components/tokens';
import { View } from '@actual-app/components/view';
import type { ReceiptView } from '@actual-app/core/server/receipts/receipts';

import { FinancialText } from '#components/FinancialText';
import { useFormat } from '#hooks/useFormat';

type ReceiptItemsProps = {
  receipt: ReceiptView;
};

/** A receipt's items, then what they add up to per category */
export function ReceiptItems({ receipt }: ReceiptItemsProps) {
  const { t } = useTranslation();
  const format = useFormat();
  const unknown = new Set(receipt.unknown_categories);
  // Receipts imported before items were kept have one unnamed line per category
  const hasNames = receipt.items.some(item => item.name);

  function categoryLabel(category: string | null) {
    if (category == null) {
      return (
        <Text style={{ color: theme.pageTextSubdued }}>
          <Trans>Uncategorized</Trans>
        </Text>
      );
    }
    if (unknown.has(category)) {
      return (
        <Text
          style={{ color: theme.errorText }}
          title={t('No category is named {{name}}', { name: category })}
        >
          {category}?
        </Text>
      );
    }
    return <Text>{category}</Text>;
  }

  return (
    <View
      style={{
        padding: `${spacing.sm}px ${spacing.md}px ${spacing.md}px`,
        borderTop: `1px solid ${theme.tableBorder}`,
      }}
    >
      <View style={{ maxWidth: 640 }}>
        {hasNames ? (
          receipt.items.map((item, index) => (
            <View key={index} style={rowStyle}>
              <Text style={{ flex: 1 }}>{item.name ?? ''}</Text>
              <View style={{ width: 200 }}>{categoryLabel(item.category)}</View>
              <FinancialText style={amountStyle}>
                {format(-item.amount, 'financial')}
              </FinancialText>
            </View>
          ))
        ) : (
          <Text style={{ color: theme.pageTextSubdued, padding: '4px 0' }}>
            <Trans>
              Imported before item names were kept. Import the file again to see
              the items.
            </Trans>
          </Text>
        )}

        <View
          style={{
            marginTop: spacing.sm,
            paddingTop: spacing.sm,
            borderTop: `1px solid ${theme.tableBorder}`,
          }}
        >
          {receipt.lines.length > 1 &&
            receipt.lines.map((line, index) => (
              <View key={index} style={rowStyle}>
                <View style={{ flex: 1 }} />
                <View style={{ width: 200 }}>
                  {categoryLabel(line.category)}
                </View>
                <FinancialText
                  style={{ ...amountStyle, color: theme.pageTextSubdued }}
                >
                  {format(-line.amount, 'financial')}
                </FinancialText>
              </View>
            ))}
          <View style={rowStyle}>
            <View style={{ flex: 1 }} />
            <Text style={{ width: 200, fontWeight: 600 }}>
              <Trans>Total</Trans>
            </Text>
            <FinancialText style={{ ...amountStyle, fontWeight: 600 }}>
              {format(-receipt.amount, 'financial')}
            </FinancialText>
          </View>
        </View>
      </View>
    </View>
  );
}

const rowStyle: CSSProperties = {
  flexDirection: 'row',
  alignItems: 'baseline',
  gap: spacing.md,
  padding: '3px 0',
};

const amountStyle: CSSProperties = {
  width: 90,
  textAlign: 'right',
};
