package mage.cards.e;

import mage.Mana;
import mage.abilities.Ability;
import mage.abilities.common.LandfallAbility;
import mage.abilities.effects.OneShotEffect;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.Zone;
import mage.counters.CounterType;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.players.Player;
import mage.util.CardUtil;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class ExploratoryMission extends CardImpl {

    public ExploratoryMission(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ENCHANTMENT}, "{2}{R}{R}");

        // Landfall -- Whenever a land you control enters, put a quest counter on this enchantment. Then exile cards from the top of your library until you exile a nonland card. You may play that card this turn. If this enchantment has five or more quest counters on it, add {R}{R}.
        this.addAbility(new LandfallAbility(new ExploratoryMissionEffect()));
    }

    private ExploratoryMission(final ExploratoryMission card) {
        super(card);
    }

    @Override
    public ExploratoryMission copy() {
        return new ExploratoryMission(this);
    }
}

class ExploratoryMissionEffect extends OneShotEffect {

    ExploratoryMissionEffect() {
        super(Outcome.PlayForFree);
        staticText = "put a quest counter on this enchantment. Then exile cards from the top of your library until you "
                + "exile a nonland card. You may play that card this turn. If this enchantment has five or more quest "
                + "counters on it, add {R}{R}";
    }

    private ExploratoryMissionEffect(final ExploratoryMissionEffect effect) {
        super(effect);
    }

    @Override
    public ExploratoryMissionEffect copy() {
        return new ExploratoryMissionEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null) {
            return false;
        }
        Permanent mission = source.getSourcePermanentIfItStillExists(game);
        if (mission != null) {
            mission.addCounters(CounterType.QUEST.createInstance(), source, game);
        }
        for (Card card : controller.getLibrary().getCards(game)) {
            controller.moveCards(card, Zone.EXILED, source, game);
            if (!card.isLand(game)) {
                CardUtil.makeCardPlayable(game, source, card, false, Duration.EndOfTurn, false);
                break;
            }
        }
        Permanent current = source.getSourcePermanentOrLKI(game);
        if (current != null && current.getCounters(game).getCount(CounterType.QUEST) >= 5) {
            controller.getManaPool().addMana(Mana.RedMana(2), game, source);
        }
        return true;
    }
}
