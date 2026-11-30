package mage.cards.f;

import mage.abilities.Ability;
import mage.abilities.effects.OneShotEffect;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.cards.Cards;
import mage.cards.CardsImpl;
import mage.constants.CardType;
import mage.constants.Outcome;
import mage.constants.WatcherScope;
import mage.constants.Zone;
import mage.filter.StaticFilters;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.game.stack.Spell;
import mage.players.Player;
import mage.target.TargetCard;
import mage.watchers.Watcher;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class FirstContact extends CardImpl {

    public FirstContact(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.INSTANT}, "{1}{G}");

        // Mill four cards. You may put a permanent card from among them into your hand. If this spell is the first spell you've cast this game, you gain 2 life.
        this.getSpellAbility().addEffect(new FirstContactEffect());
        this.getSpellAbility().addWatcher(new FirstContactWatcher());
    }

    private FirstContact(final FirstContact card) {
        super(card);
    }

    @Override
    public FirstContact copy() {
        return new FirstContact(this);
    }
}

class FirstContactEffect extends OneShotEffect {

    FirstContactEffect() {
        super(Outcome.ReturnToHand);
        staticText = "mill four cards. You may put a permanent card from among them into your hand. "
                + "If this spell is the first spell you've cast this game, you gain 2 life";
    }

    private FirstContactEffect(final FirstContactEffect effect) {
        super(effect);
    }

    @Override
    public FirstContactEffect copy() {
        return new FirstContactEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null) {
            return false;
        }
        Cards milled = controller.millCards(4, source, game);
        game.processAction();
        Cards permanents = new CardsImpl();
        for (Card card : milled.getCards(game)) {
            if (card.isPermanent(game) && game.getState().getZone(card.getId()) == Zone.GRAVEYARD) {
                permanents.add(card);
            }
        }
        if (!permanents.isEmpty()) {
            TargetCard target = new TargetCard(0, 1, Zone.GRAVEYARD, StaticFilters.FILTER_CARD_PERMANENT);
            target.withNotTarget(true);
            controller.choose(Outcome.ReturnToHand, permanents, target, source, game);
            Card card = game.getCard(target.getFirstTarget());
            if (card != null) {
                controller.moveCards(card, Zone.HAND, source, game);
            }
        }
        FirstContactWatcher watcher = game.getState().getWatcher(FirstContactWatcher.class);
        Spell spell = game.getSpellOrLKIStack(source.getSourceId());
        if (watcher != null && spell != null && watcher.isFirstSpell(controller.getId(), spell, game)) {
            controller.gainLife(2, game, source);
        }
        return true;
    }
}

class FirstContactWatcher extends Watcher {

    // the first spell each player cast this game, by the card's id and zone change counter
    private final Map<UUID, String> firstSpells = new HashMap<>();

    FirstContactWatcher() {
        super(WatcherScope.GAME);
    }

    @Override
    public void watch(GameEvent event, Game game) {
        if (event.getType() != GameEvent.EventType.SPELL_CAST || firstSpells.containsKey(event.getPlayerId())) {
            return;
        }
        Spell spell = game.getSpell(event.getTargetId());
        if (spell != null) {
            firstSpells.put(event.getPlayerId(), key(spell, game));
        }
    }

    @Override
    public void reset() {
        // counts the whole game
    }

    boolean isFirstSpell(UUID playerId, Spell spell, Game game) {
        return key(spell, game).equals(firstSpells.get(playerId));
    }

    private static String key(Spell spell, Game game) {
        return spell.getSourceId() + "_" + spell.getZoneChangeCounter(game);
    }
}
