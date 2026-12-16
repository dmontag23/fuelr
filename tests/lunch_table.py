"""The price and nutrition columns of a lunch proposal at 80 characters."""

# Feedr gives the same figures for each menu item in the fixtures. The model
# estimates the same figures for each option choice.
ONE_ITEM = "   400      20 g      35 g     20 g"
TWO_ITEMS = "   800      40 g      70 g     40 g"
THREE_ITEMS = "  1200      60 g     105 g     60 g"
FOUR_ITEMS = "  1600      80 g     140 g     80 g"
ONE_CHOICE = "  ~100      ~5 g     ~11 g     ~4 g"
ITEM_WITH_CHOICE = "  ~500     ~25 g     ~46 g    ~24 g"
ITEM_WITH_TWO_CHOICES = "  ~600     ~30 g     ~57 g    ~28 g"
NO_FIGURES = "     —         —         —        —"
MIXED_ESTIMATES = "  ~ estimated · unmarked figures from Feedr\n"


def lunch_table(*rows: tuple[str, str]) -> str:
    """Pads each expected price and label up to the four nutrition columns.

    The last row is the total. A label can include the lines that follow a
    long name, for example when the user ordered the item on Feedr's website.
    """
    lines = [f"{'  Price  Item':<45}  kcal   Protein     Carbs      Fat"]
    for number, (label, figures) in enumerate(rows, 1):
        if number == len(rows):
            lines.append("─" * 80)
        first, *continuation = label.splitlines()
        lines.append(f"{first:<45}{figures}")
        lines.extend(continuation)
    return "\n".join(lines) + "\n"
