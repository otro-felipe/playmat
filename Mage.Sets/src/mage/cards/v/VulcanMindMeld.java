package mage.cards.v;

import mage.abilities.Ability;
import mage.abilities.effects.ContinuousEffect;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.asthought.MayLookAtTargetCardEffect;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.game.Game;
import mage.players.Player;
import mage.target.common.TargetOpponent;
import mage.target.targetpointer.FixedTarget;
import mage.util.CardUtil;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class VulcanMindMeld extends CardImpl {

    public VulcanMindMeld(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.SORCERY}, "{U}");

        // Target opponent looks at the top card of your library, then exiles it face down. You look at the top two cards of their library, then exile them face down. For each card exiled this way, the player who exiled it may play it for as long as it remains exiled. Mana of any type can be spent to cast spells this way.
        this.getSpellAbility().addEffect(new VulcanMindMeldEffect());
        this.getSpellAbility().addTarget(new TargetOpponent());
    }

    private VulcanMindMeld(final VulcanMindMeld card) {
        super(card);
    }

    @Override
    public VulcanMindMeld copy() {
        return new VulcanMindMeld(this);
    }
}

class VulcanMindMeldEffect extends OneShotEffect {

    VulcanMindMeldEffect() {
        super(Outcome.PlayForFree);
        staticText = "target opponent looks at the top card of your library, then exiles it face down. You look at the "
                + "top two cards of their library, then exile them face down. For each card exiled this way, the player "
                + "who exiled it may play it for as long as it remains exiled. Mana of any type can be spent to cast "
                + "spells this way";
    }

    private VulcanMindMeldEffect(final VulcanMindMeldEffect effect) {
        super(effect);
    }

    @Override
    public VulcanMindMeldEffect copy() {
        return new VulcanMindMeldEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        Player opponent = game.getPlayer(getTargetPointer().getFirst(game, source));
        if (controller == null || opponent == null) {
            return false;
        }
        for (Card card : controller.getLibrary().getTopCards(game, 1)) {
            exileFaceDown(opponent, card, game, source);
        }
        for (Card card : opponent.getLibrary().getTopCards(game, 2)) {
            exileFaceDown(controller, card, game, source);
        }
        return true;
    }

    private static void exileFaceDown(Player exiler, Card card, Game game, Ability source) {
        exiler.lookAtCards(CardUtil.getSourceLogName(game, source), card, game);
        card.setFaceDown(true, game);
        if (!exiler.moveCardsToExile(card, source, game, false, CardUtil.getExileZoneId(game, source), CardUtil.getSourceName(game, source))) {
            return;
        }
        card.setFaceDown(true, game);
        CardUtil.makeCardPlayable(game, source, card, false, Duration.Custom, true, exiler.getId(), null);
        ContinuousEffect look = new MayLookAtTargetCardEffect(exiler.getId());
        look.setTargetPointer(new FixedTarget(card.getId(), game));
        game.addEffect(look, source);
    }
}
