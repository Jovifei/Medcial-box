import 'package:flutter/cupertino.dart';

import '../theme/app_colors.dart';
import '../theme/app_spacing.dart';
import '../theme/app_typography.dart';

/// All four counts describe medicines, not batches. Keep the two screens in sync.
enum StockSignal {
  expired(
    '已过期',
    CupertinoIcons.exclamationmark_circle_fill,
    AppSemanticColors.systemRed,
  ),
  due('临期', CupertinoIcons.clock_fill, AppSemanticColors.systemOrange),
  low('低库存', CupertinoIcons.cube_box_fill, AppSemanticColors.systemIndigo),
  check(
    '待核对',
    CupertinoIcons.question_circle_fill,
    AppSemanticColors.systemBlue,
  );

  const StockSignal(this.label, this.icon, this.tint);
  final String label;
  final IconData icon;
  final Color tint;
}

class StockSignalStrip extends StatelessWidget {
  const StockSignalStrip({
    super.key,
    required this.items,
    required this.onSelect,
  });

  final List<({StockSignal signal, int count, bool selected, Key key})> items;
  final ValueChanged<StockSignal> onSelect;

  @override
  Widget build(BuildContext context) {
    final secondary = AppSemanticColors.cabinetSecondary.resolveFrom(context);
    final label = CupertinoColors.label.resolveFrom(context);
    final accent = AppSemanticColors.cabinetLink.resolveFrom(context);
    final scaler = MediaQuery.textScalerOf(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: CupertinoColors.secondarySystemGroupedBackground.resolveFrom(
          context,
        ),
        borderRadius: BorderRadius.circular(AppSpacing.cardRadius),
      ),
      child: Padding(
        padding: const EdgeInsets.all(4),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final cell = scaler.scale(13) * 3 + 16;
            final columns = constraints.maxWidth >= cell * 4
                ? 4
                : constraints.maxWidth >= cell * 2
                ? 2
                : 1;
            return Wrap(
              children: [
                for (final item in items)
                  SizedBox(
                    width: constraints.maxWidth / columns,
                    child: Semantics(
                      selected: item.selected,
                      child: CupertinoButton(
                        key: item.key,
                        minimumSize: const Size(48, 48),
                        padding: const EdgeInsets.symmetric(
                          vertical: 10,
                          horizontal: 2,
                        ),
                        borderRadius: BorderRadius.circular(12),
                        color: item.selected
                            ? accent.withValues(alpha: .10)
                            : null,
                        onPressed: () => onSelect(item.signal),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Wrap(
                              spacing: 5,
                              alignment: WrapAlignment.center,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              children: [
                                Icon(
                                  item.signal.icon,
                                  size: 18,
                                  color: item.signal.tint,
                                ),
                                Text(
                                  '${item.count}',
                                  style: AppType.title1.copyWith(
                                    fontWeight: FontWeight.w700,
                                    color: item.selected ? accent : label,
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 3),
                            Text(
                              item.signal.label,
                              textAlign: TextAlign.center,
                              style: AppType.subhead.copyWith(
                                fontWeight: item.selected
                                    ? FontWeight.w600
                                    : FontWeight.w400,
                                color: item.selected ? accent : secondary,
                                decoration: item.selected
                                    ? TextDecoration.underline
                                    : null,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

/// Settings symbols retain the same silhouette on either appearance.
class SettingsSymbol extends StatelessWidget {
  const SettingsSymbol(this.icon, this.color, {super.key});
  final IconData icon;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    width: 30,
    height: 30,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      color: color,
      borderRadius: BorderRadius.circular(8),
    ),
    child: Icon(icon, size: 19, color: CupertinoColors.white),
  );
}
