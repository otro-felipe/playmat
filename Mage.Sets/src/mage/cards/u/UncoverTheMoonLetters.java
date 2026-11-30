package mage.cards.u;

import mage.Mana;
import mage.abilities.Ability;
import mage.abilities.common.SpellCastControllerTriggeredAbility;
import mage.abilities.costs.mana.ManaCost;
import mage.abilities.effects.OneShotEffect;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Outcome;
import mage.filter.StaticFilters;
import mage.game.Game;
import mage.game.stack.Spell;
import mage.players.Player;

import java.util.Optional;
import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class UncoverTheMoonLetters extends CardImpl {

    public UncoverTheMoonLetters(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ENCHANTMENT}, "{3}{U}");

        // Whenever you cast a noncreature spell, you may draw X cards, where X is the amount of mana spent to cast that spell. If you do, discard two cards.
        this.addAbility(new SpellCastControllerTriggeredAbility(
                new UncoverTheMoonLettersEffect(), StaticFilters.FILTER_SPELL_NON_CREATURE, false
        ));
    }

    private UncoverTheMoonLetters(final UncoverTheMoonLetters card) {
        super(card);
    }

    @Override
    public UncoverTheMoonLetters copy() {
        return new UncoverTheMoonLetters(this);
    }
}

class UncoverTheMoonLettersEffect extends OneShotEffect {

    UncoverTheMoonLettersEffect() {
        super(Outcome.DrawCard);
        staticText = "you may draw X cards, where X is the amount of mana spent to cast that spell. If you do, discard two cards";
    }

    private UncoverTheMoonLettersEffect(final UncoverTheMoonLettersEffect effect) {
        super(effect);
    }

    @Override
    public UncoverTheMoonLettersEffect copy() {
        return new UncoverTheMoonLettersEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null) {
            return false;
        }
        int spent = Optional
                .ofNullable(this.getValue("spellCast"))
                .map(Spell.class::cast)
                .map(Spell::getStackAbility)
                .map(Ability::getManaCostsToPay)
                .map(ManaCost::getUsedManaToPay)
                .map(Mana::count)
                .orElse(0);
        if (spent < 1 || !controller.chooseUse(Outcome.DrawCard, "Draw " + spent + " card(s), then discard two cards?", source, game)) {
            return false;
        }
        controller.drawCards(spent, source, game);
        controller.discard(2, false, false, source, game);
        return true;
    }
}
