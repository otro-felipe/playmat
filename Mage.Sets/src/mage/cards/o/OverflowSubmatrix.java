package mage.cards.o;

import mage.MageIdentifier;
import mage.MageInt;
import mage.MageObject;
import mage.MageObjectReference;
import mage.abilities.common.CastFromGraveyardOnceDuringEachOfYourTurnAbility;
import mage.abilities.effects.common.counter.AddCounterEnteringCreatureEffect;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.WatcherScope;
import mage.counters.CounterType;
import mage.filter.FilterCard;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.game.stack.Spell;
import mage.watchers.Watcher;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class OverflowSubmatrix extends CardImpl {

    private static final FilterCard filter = new FilterCard("an artifact creature spell");

    static {
        filter.add(CardType.ARTIFACT.getPredicate());
        filter.add(CardType.CREATURE.getPredicate());
    }

    public OverflowSubmatrix(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ARTIFACT, CardType.CREATURE}, "{2}{B}");

        this.subtype.add(SubType.BORG);
        this.power = new MageInt(3);
        this.toughness = new MageInt(3);

        // Once during each of your turns, you may cast an artifact creature spell from your graveyard. If you cast a spell this way, that artifact creature enters with a finality counter on it.
        this.addAbility(new CastFromGraveyardOnceDuringEachOfYourTurnAbility(filter), new OverflowSubmatrixWatcher());
    }

    private OverflowSubmatrix(final OverflowSubmatrix card) {
        super(card);
    }

    @Override
    public OverflowSubmatrix copy() {
        return new OverflowSubmatrix(this);
    }
}

class OverflowSubmatrixWatcher extends Watcher {

    OverflowSubmatrixWatcher() {
        super(WatcherScope.GAME);
    }

    @Override
    public void watch(GameEvent event, Game game) {
        if (event.getType() != GameEvent.EventType.SPELL_CAST
                || !event.hasApprovingIdentifier(MageIdentifier.OnceOnYourTurnCastFromGraveyard)
                || event.getApprovingObject() == null) {
            return;
        }
        MageObjectReference approver = event.getApprovingObject().getApprovingMageObjectReference();
        MageObject approvingObject = approver == null ? null : game.getPermanentOrLKIBattlefield(approver.getSourceId());
        if (approvingObject == null || !"Overflow Submatrix".equals(approvingObject.getName())) {
            return;
        }
        Spell spell = game.getSpell(event.getTargetId());
        if (spell != null) {
            game.getState().addEffect(new AddCounterEnteringCreatureEffect(
                    new MageObjectReference(spell.getCard(), game),
                    CounterType.FINALITY.createInstance(), Outcome.UnboostCreature
            ), spell.getSpellAbility());
        }
    }
}
